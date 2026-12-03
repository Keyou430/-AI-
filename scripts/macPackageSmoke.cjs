const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

async function findMacApp(outputDirectory) {
  const apps = [];
  for (const entry of await fs.readdir(outputDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(outputDirectory, entry.name);
    if (entry.name.endsWith('.app')) apps.push(directory);
    else for (const child of await fs.readdir(directory, { withFileTypes: true })) {
      if (child.isDirectory() && child.name.endsWith('.app')) apps.push(path.join(directory, child.name));
    }
  }
  assert.equal(apps.length, 1, 'Mac 构建目录必须包含唯一的 .app，禁止猜测旧产物');
  return apps[0];
}

function verifyMetadata(metadata, binding, includesLocalAuth, version) {
  assert.equal(metadata.version, version, '应用版本与源码版本不一致');
  assert.equal(metadata.authMode, 'remote', '必须是远程授权包');
  assert.deepEqual(binding, { binding: 'installation' }, '绑定配置不得包含实际服务器地址');
  assert.equal(includesLocalAuth, false, '不得打包本机管理员授权实现');
}

async function main() {
  assert.equal(process.platform, 'darwin', '此验收入口只在 macOS 云端或 Mac 运行');
  const root = path.resolve(__dirname, '..');
  const { version } = require(path.join(root, 'package.json'));
  const arch = process.argv[2] || process.arch;
  assert.ok(['arm64', 'x64'].includes(arch), '不支持的目标架构');
  assert.equal(process.arch, arch, '必须在对应架构的原生运行器验证，不接受模拟运行');
  const signed = process.argv.includes('--signed');
  const directory = signed ? 'release/mac-signed' : 'release/mac';
  const app = await findMacApp(path.join(root, directory));
  if (signed) {
    // 不凭命令行标志宣称公证成功：必须有本轮签名证据并再次核对系统装订票据。
    const evidence = JSON.parse(await fs.readFile(path.join(root, 'release/mac-signed-validation/signing.json'), 'utf8'));
    assert.equal(evidence.commit, process.env.CANDIDATE_SHA);
    assert.equal(evidence.version, version);
    assert.equal(evidence.arch, arch);
    assert.equal(evidence.developerId, true);
    assert.equal(evidence.dmgNotarization.status, 'Accepted');
    execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'pipe' });
    execFileSync('spctl', ['--assess', '--type', 'execute', app], { stdio: 'pipe' });
  }
  const plist = path.join(app, 'Contents/Info.plist');
  const executable = execFileSync('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
  assert.equal(path.basename(executable), executable, '应用可执行文件名无效');
  const binary = path.join(app, 'Contents/MacOS', executable);
  const binaryArchitectures = execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim().split(/\s+/);
  assert.deepEqual(binaryArchitectures, [arch === 'x64' ? 'x86_64' : 'arm64'], '最终二进制架构不符');
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'pipe' });
  const asar = require('@electron/asar');
  const archive = path.join(app, 'Contents/Resources/app.asar');
  const readEntry = file => asar.extractFile(archive, path.normalize(file));
  const entries = asar.listPackage(archive).map(file => file.replaceAll('\\', '/').replace(/^\//, ''));
  verifyMetadata(JSON.parse(readEntry('package.json')), JSON.parse(readEntry('dist-electron/auth-config.json')),
    entries.includes('dist-electron/services/authService.js'), version);
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const wire = await getCurrentFuseWire(app);
  for (const [name, enabled] of Object.entries({ RunAsNode: false, EnableNodeOptionsEnvironmentVariable: false,
    EnableNodeCliInspectArguments: false, EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true })) {
    assert.equal(wire[FuseV1Options[name]], enabled ? 49 : 48, '安全 fuse 不符合配置：' + name);
  }
  const matched = [];
  // 逐文件核对本次编译输出，避免只检查版本号却误用了旧 ASAR。
  async function compare(directory, prefix) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const relative = path.join(prefix, entry.name);
      if (entry.isDirectory()) await compare(path.join(directory, entry.name), relative);
      else if (!/^dist-electron[\\/]services[\\/]authService\.js(?:\.map)?$/.test(relative)) {
        assert.ok((await fs.readFile(path.join(root, relative))).equals(readEntry(relative)), '应用载荷与本次编译不一致：' + relative);
        matched.push(relative);
      }
    }
  }
  await compare(path.join(root, 'dist'), 'dist');
  await compare(path.join(root, 'dist-electron'), 'dist-electron');
  const output = path.join(root, signed ? 'release/mac-signed-validation' : 'release/mac-validation');
  await fs.mkdir(output, { recursive: true });
  const report = { version, arch, platform: process.platform, app, archive, binaryArchitectures,
    compiledFilesMatched: matched.length, asarSha256: createHash('sha256').update(await fs.readFile(archive)).digest('hex'),
    fusesVerified: true, signature: signed ? 'developer-id-candidate' : 'ad-hoc-internal-only', developerId: signed, notarized: signed,
    finalAppFirstBinding: 'pending-stage-2', minimumClientOS: 'not-established' };
  await fs.writeFile(path.join(output, 'package-inspection.json'), JSON.stringify(report, null, 2) + '\n');
  const setup = spawnSync(require('electron'), [path.join(root, 'scripts/macAuthSetupSmoke.cjs'), archive], {
    cwd: root, stdio: 'inherit', timeout: 120000, env: { ...process.env, REMIX_SMOKE_OUTPUT: output },
  });
  if (setup.error) throw setup.error;
  assert.equal(setup.status, 0, 'Mac 首次连接设置专项验收失败');
  report.bindingSetupSmoke = true;
  const native = spawnSync(process.execPath, [path.join(root, 'scripts/macNativeStartupSmoke.cjs'), binary, output], {
    cwd: root, stdio: 'inherit', timeout: 120000, env: process.env,
  });
  if (native.error) throw native.error;
  assert.equal(native.status, 0, '最终 .app 原生启动验收失败');
  report.finalAppFirstBinding = 'native-setup-screen-and-existing-binding-login-verified';
  report.successfulNativeHttpsBinding = 'pending-human-acceptance';
  // 测试后重新核对签名，证明未为测试改动正式资源。
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
  await fs.writeFile(path.join(output, 'package-inspection.json'), JSON.stringify(report, null, 2) + '\n');
  // 现有回放由开发版 Electron 执行正式载荷；不把它冒充签名 .app 的首次启动验收。
  const result = spawnSync(require('electron'), [path.join(root, 'scripts/desktopSmoke.cjs'), archive], {
    cwd: root, stdio: 'inherit', timeout: 180000,
    env: { ...process.env, REMIX_SMOKE_OUTPUT: output },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, '正式 ASAR 业务回放失败');
  report.payloadSmoke = true;
  const persistence = spawnSync(process.execPath, [path.join(root, 'scripts/macPersistenceSmoke.cjs'), archive], {
    cwd: root, stdio: 'inherit', timeout: 480000, env: { ...process.env, REMIX_SMOKE_OUTPUT: output },
  });
  if (persistence.error) throw persistence.error;
  assert.equal(persistence.status, 0, 'Mac 系统加密与跨进程持久化验收失败');
  report.persistenceSmoke = true;
  await fs.writeFile(path.join(output, 'package-inspection.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}

module.exports = { findMacApp, verifyMetadata };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
