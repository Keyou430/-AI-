const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { findMacApp } = require('./macPackageSmoke.cjs');

function run(command, args, env = process.env) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', env, timeout: 2400000 });
  } catch {
    // 原始子进程错误包含命令参数，可能有 P12/Apple 密码；禁止直接打印。
    throw new Error(command + ' 执行失败（命令参数与输出已隐藏）');
  }
}

function signingPaths(env) {
  assert.ok(path.isAbsolute(env.RUNNER_TEMP || ''), '缺少运行器临时目录');
  assert.match(env.GITHUB_RUN_ID || '', /^\d+$/, '无效的运行编号');
  assert.match(env.GITHUB_RUN_ATTEMPT || '', /^\d+$/, '无效的运行次数');
  assert.ok(['arm64', 'x64'].includes(env.CANDIDATE_ARCH), '无效架构');
  const directory = path.resolve(env.RUNNER_TEMP,
    'mac-signing-' + env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT + '-' + env.CANDIDATE_ARCH);
  assert.equal(path.dirname(directory), path.resolve(env.RUNNER_TEMP), '临时目录越界');
  return { directory, keychain: path.join(directory, 'signing.keychain-db'), p12: path.join(directory, 'identity.p12') };
}

function verifyIdentity(text, team) {
  assert.match(team || '', /^[A-Z0-9]{10}$/, '无效的 Apple Team ID');
  const identities = [...text.matchAll(/([A-F0-9]{40})\s+"Developer ID Application: [^"\r\n]+ \(([A-Z0-9]{10})\)"/g)];
  assert.equal(identities.length, 1, '临时钥匙串必须恰有一个有效 Developer ID Application 身份');
  assert.equal(identities[0][2], team, '证书 Team ID 与公证团队不一致');
  return identities[0][1];
}

function verifySignature(text, team, app = true) {
  assert.ok(text.includes('Authority=Developer ID Application:'), '不是 Developer ID 签名');
  assert.ok(text.split(/\r?\n/).includes('TeamIdentifier=' + team), '签名 Team ID 不匹配');
  assert.match(text, /^Timestamp=.+/m, '缺少安全时间戳');
  if (app) assert.match(text, /flags=.*\bruntime\b/, '未启用 Hardened Runtime');
}

function acceptedSubmission(result) {
  assert.equal(result.status, 'Accepted', 'Apple 公证未达到 Accepted，禁止生成通过记录');
  assert.match(result.id || '', /^[a-f0-9-]{36}$/i, '缺少有效公证提交编号');
  return { id: result.id, status: result.status };
}

function cleanup(env) {
  const locations = signingPaths(env);
  if (fs.existsSync(locations.keychain)) run('security', ['delete-keychain', locations.keychain]);
  // 只清理由本次运行明确命名、位于 RUNNER_TEMP 内的目录。
  fs.rmSync(locations.directory, { recursive: true, force: true });
}

async function main(env = process.env) {
  assert.equal(process.platform, 'darwin', '签名仅在一次性 Mac 运行器执行');
  assert.equal(env.GITHUB_ACTIONS, 'true', '不在本地导入发布凭据');
  if (process.argv.includes('--cleanup')) { cleanup(env); return; }
  assert.equal(process.arch, env.CANDIDATE_ARCH, '必须使用原生架构运行器');
  for (const name of ['MAC_CERT_P12_BASE64', 'MAC_CERT_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
    assert.ok(env[name]?.trim(), '缺少签名或公证凭据；拒绝降级为内部包');
  }
  const root = path.resolve(__dirname, '..');
  const locations = signingPaths(env);
  fs.mkdirSync(locations.directory, { mode: 0o700 });
  try {
    const p12 = Buffer.from(env.MAC_CERT_P12_BASE64, 'base64');
    assert.ok(p12.length > 0 && p12.length < 1024 * 1024, '证书内容为空或异常过大');
    fs.writeFileSync(locations.p12, p12, { mode: 0o600, flag: 'wx' });
    const password = randomBytes(32).toString('hex');
    run('security', ['create-keychain', '-p', password, locations.keychain]);
    run('security', ['set-keychain-settings', '-lut', '3600', locations.keychain]);
    run('security', ['unlock-keychain', '-p', password, locations.keychain]);
    run('security', ['import', locations.p12, '-k', locations.keychain, '-P', env.MAC_CERT_PASSWORD,
      '-T', '/usr/bin/codesign', '-T', '/usr/bin/security']);
    fs.unlinkSync(locations.p12);
    run('security', ['set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, locations.keychain]);
    const identity = verifyIdentity(run('security', ['find-identity', '-v', '-p', 'codesigning', locations.keychain]), env.APPLE_TEAM_ID);
    const profile = 'macos-candidate';
    run('xcrun', ['notarytool', 'store-credentials', profile, '--apple-id', env.APPLE_ID,
      '--team-id', env.APPLE_TEAM_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD, '--keychain', locations.keychain]);
    // 构建子进程只持有临时钥匙串路径，不继承原始证书、密码和 GitHub 令牌。
    const childEnv = { ...env, CSC_KEYCHAIN: locations.keychain, CSC_NAME: identity,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false', APPLE_KEYCHAIN: locations.keychain, APPLE_KEYCHAIN_PROFILE: profile };
    for (const key of ['MAC_CERT_P12_BASE64', 'MAC_CERT_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD',
      'APPLE_TEAM_ID', 'GH_TOKEN', 'GITHUB_TOKEN', 'CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_FOR_PULL_REQUEST']) delete childEnv[key];
    const output = path.join(root, 'release/mac-signed');
    assert.equal(fs.existsSync(output), false, '签名输出已存在，拒绝混入旧候选');
    run(process.execPath, [path.join(root, 'node_modules/electron-builder/cli.js'), '--config',
      'electron-builder.mac-signed.cjs', '--mac', 'dmg', '--' + env.CANDIDATE_ARCH, '--publish', 'never'], childEnv);
    const app = await findMacApp(output);
    // codesign -dv 的诊断写在 stderr，单独捕获；仍不输出原始错误。
    function signature(file, isApp) {
      let result;
      try { result = require('node:child_process').spawnSync('codesign', ['-dv', '--verbose=4', file], { encoding: 'utf8' }); }
      catch { throw new Error('读取签名元数据失败'); }
      assert.equal(result.status, 0, '读取签名元数据失败');
      verifySignature(result.stderr, env.APPLE_TEAM_ID, isApp);
      run('codesign', ['--verify', '--deep', '--strict', file]);
    }
    signature(app, true);
    run('xcrun', ['stapler', 'validate', app]);
    run('spctl', ['--assess', '--type', 'execute', app]);
    const dmgs = fs.readdirSync(output).filter(file => file.endsWith('.dmg'));
    assert.equal(dmgs.length, 1, '必须生成唯一 DMG');
    const dmg = path.join(output, dmgs[0]);
    signature(dmg, false);
    const submission = acceptedSubmission(JSON.parse(run('xcrun', ['notarytool', 'submit', dmg,
      '--keychain-profile', profile, '--keychain', locations.keychain, '--wait', '--timeout', '20m', '--output-format', 'json'])));
    run('xcrun', ['stapler', 'staple', dmg]);
    run('xcrun', ['stapler', 'validate', dmg]);
    run('codesign', ['--verify', '--strict', dmg]);
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg]);
    run('hdiutil', ['verify', dmg]);
    const sha256 = createHash('sha256').update(fs.readFileSync(dmg)).digest('hex');
    const evidence = path.join(root, 'release/mac-signed-validation');
    fs.mkdirSync(evidence, { recursive: true });
    fs.writeFileSync(path.join(evidence, 'SHA256SUMS.txt'), sha256 + '  ' + dmgs[0] + '\n');
    fs.writeFileSync(path.join(evidence, 'signing.json'), JSON.stringify({
      commit: env.CANDIDATE_SHA, version: require('../package.json').version, arch: env.CANDIDATE_ARCH,
      file: dmgs[0], sha256, developerId: true, hardenedRuntime: true, appStapleValidated: true,
      dmgNotarization: submission, dmgStapleValidated: true, gatekeeperAssessment: true,
      humanAcceptance: 'pending', published: false,
    }, null, 2) + '\n');
    console.log('Developer ID、应用与 DMG 公证/装订校验通过；仅生成候选，未发布。');
  } finally { cleanup(env); }
}

module.exports = { signingPaths, verifyIdentity, verifySignature, acceptedSubmission };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
