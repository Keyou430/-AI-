const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const output = process.env.REMIX_SMOKE_OUTPUT && path.resolve(process.env.REMIX_SMOKE_OUTPUT);
const phases = ['seed', 'edit', 'verify', 'linkdigest', 'review', 'fresh'];
const report = {
  suite: 'mac-persistence', runner: 'development-electron-loading-actual-asar', finalNativeAppKeychain: 'pending-human-acceptance', status: 'running', platform: process.platform, arch: process.arch,
  startedAt: new Date().toISOString(), phases: [], processRestarts: 0, systemEncryption: null,
  coverage: {
    knowledge: '通过知识库缓冲区解析中文文件名及正文，验证数据库正文和启用状态跨进程持久化',
    api: '真实 safeStorage 保存及读取测试密钥，检查加密文件、浏览器存储和日志无明文；模型和解析请求使用测试响应',
    chinesePaths: 'userData 位于中文目录；知识库使用中文文件名与中文内容，未测试系统文件选择器或任意外部路径',
    fresh: 'fresh 使用全新 userData，检查配置、关键词和知识库为空',
    renderer: 'CI=true 时仅在 Mac 测试进程关闭硬件加速，使用真实 renderer，未启用视口模拟',
    exclusions: ['未模拟或验证系统权限拒绝和人工授权交互', '未调用真实付费 API', '未测试打包应用的首次绑定窗口'],
  },
};
let temporaryRoot;
let temporaryParent;
let server;
let child;
let interrupted;
function stopChild(signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
}
const onInterrupt = () => { interrupted = 'SIGINT'; stopChild('SIGTERM'); };
const onTerminate = () => { interrupted = 'SIGTERM'; stopChild('SIGTERM'); };
process.once('SIGINT', onInterrupt);
process.once('SIGTERM', onTerminate);

async function writeReport() {
  if (!output) return;
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'mac-persistence-smoke.json'), JSON.stringify(report, null, 2) + '\n');
}

async function runPhase(phase, directory, asar, fixtureOrigin, password) {
  if (interrupted) throw new Error('验收被中断');
  const stage = { phase, status: 'running', log: `${phase}.log` };
  report.phases.push(stage);
  await writeReport();
  const env = { ...process.env, NODE_ENV: 'production', REMIX_TEST_PASSWORD: password,
    REMIX_AUTH_URL: 'https://auth.smoke.test', REMIX_MAC_SMOKE_ASAR: asar, REMIX_MAC_SMOKE_FIXTURE: fixtureOrigin };
  delete env.ELECTRON_RUN_AS_NODE;
  let stdout = ''; let stderr = ''; let timeout = false; let spawnError;
  const limit = 2 * 1024 * 1024;
  const append = (previous, chunk) => (previous + chunk.toString('utf8')).slice(-limit);
  child = spawn(require('electron'), [path.join(__dirname, 'desktopPersistenceSmoke.cjs'), root, directory, phase, '--remote', '--mac-persistence-internal'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: true,
  });
  child.once('spawn', () => {
    stage.spawned = true;
    if (phase !== 'fresh' && report.phases.slice(0, -1).some(item => item.phase !== 'fresh' && item.spawned)) report.processRestarts++;
  });
  child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
  child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
  child.on('error', error => { spawnError = error; });
  const timer = setTimeout(() => { timeout = true; stopChild('SIGKILL'); }, 60000);
  const killTimer = setInterval(() => { if (interrupted) stopChild('SIGKILL'); }, 2000);
  const result = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  clearTimeout(timer); clearInterval(killTimer); child = undefined;
  await fs.writeFile(path.join(output, stage.log), `--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`, 'utf8');
  stage.exitCode = result.code; stage.signal = result.signal;
  const markers = stdout.split(/\r?\n/).filter(line => line.startsWith('MAC_PERSISTENCE_RESULT '));
  try {
    assert.ok(!interrupted, '验收被中断');
    assert.ok(!timeout, '阶段超时');
    assert.ok(!spawnError, 'Electron 启动失败');
    assert.equal(result.code, 0, 'Electron 阶段失败');
    assert.equal(markers.length, 1, '缺少阶段结果');
    const observed = JSON.parse(markers[0].slice('MAC_PERSISTENCE_RESULT '.length));
    assert.equal(observed.phase, phase);
    assert.equal(observed.systemEncryption, true);
    assert.ok(['better-sqlite3', 'sqlite3-wasm'].includes(observed.databaseEngine));
    stage.databaseEngine = observed.databaseEngine;
    stage.systemEncryption = observed.systemEncryption;
    assert.equal(observed.hardwareAccelerationDisabled, process.env.CI === 'true');
    assert.equal(observed.viewportEmulation, false);
    stage.hardwareAccelerationDisabled = observed.hardwareAccelerationDisabled;
    stage.viewportEmulation = observed.viewportEmulation;
    stage.status = 'passed';
    if (report.phases.length === phases.length) report.systemEncryption = report.phases.every(item => item.systemEncryption === true);
  } catch (error) {
    stage.status = 'failed'; stage.reason = error.message;
    throw error;
  } finally { await writeReport(); }
}

async function main() {
  try {
    assert.ok(output, '必须设置 REMIX_SMOKE_OUTPUT 输出目录');
    await writeReport();
    assert.equal(process.platform, 'darwin', '仅支持 macOS');
    const argument = process.argv[2];
    assert.ok(argument, '必须传入本次构建的 app.asar 路径');
    const asar = await fs.realpath(path.resolve(argument));
    assert.ok(asar.endsWith('.asar') && (await fs.stat(asar)).isFile(), 'app.asar 不存在或不是文件');
    temporaryParent = await fs.realpath(os.tmpdir());
    temporaryRoot = await fs.mkdtemp(path.join(temporaryParent, 'remix-mac-persistence-'));
    const directory = path.join(temporaryRoot, '中文 路径');
    for (const name of ['original', 'fresh']) {
      const device = path.join(directory, name);
      await fs.mkdir(device, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(device, 'auth-server-binding.json'), JSON.stringify({ version: 1, url: 'https://auth.smoke.test' }), { flag: 'wx', mode: 0o600 });
    }
    const password = 'Test-' + randomUUID();
    const { createAuthServer } = require(path.join(root, 'dist-server/server/authServer.js'));
    server = await createAuthServer({ dataDirectory: path.join(temporaryRoot, 'auth-fixture'), adminPassword: password });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const fixtureOrigin = `http://127.0.0.1:${server.address().port}`;
    for (const phase of phases) await runPhase(phase, directory, asar, fixtureOrigin, password);
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.reason = error.message;
    const running = report.phases.find(stage => stage.status === 'running');
    if (running) { running.status = 'failed'; running.reason = error.message; }
    process.exitCode = 1;
  } finally {
    stopChild('SIGKILL');
    if (server) {
      try {
        server.closeAllConnections?.();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      } catch (error) {
        if (error.code !== 'ERR_SERVER_NOT_RUNNING') { report.status = 'failed'; report.serverCleanupError = error.message; process.exitCode = 1; }
      }
    }
    if (temporaryRoot) {
      try {
        const realRoot = await fs.realpath(temporaryRoot);
        assert.equal(path.dirname(realRoot), temporaryParent);
        assert.equal(realRoot, temporaryRoot);
        assert.ok(path.basename(realRoot).startsWith('remix-mac-persistence-'));
        await fs.rm(realRoot, { recursive: true, force: true });
      } catch (error) { report.status = 'failed'; report.cleanupError = error.message; process.exitCode = 1; }
    }
    report.finishedAt = new Date().toISOString();
    try { await writeReport(); } catch (error) { console.error('写入验收报告失败:', error.message); process.exitCode = 1; }
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
  }
}

main().catch(error => { console.error('验收异常:', error.message); process.exitCode = 1; });
