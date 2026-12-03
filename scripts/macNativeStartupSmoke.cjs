const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

async function logs(directory) {
  const names = await fs.readdir(path.join(directory, 'logs')).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const entries = [];
  for (const name of names.filter(name => name.endsWith('.log'))) {
    const text = await fs.readFile(path.join(directory, 'logs', name), 'utf8');
    for (const line of text.trim().split('\n').filter(Boolean)) entries.push(JSON.parse(line));
  }
  return entries;
}

async function launch(binary, directory, readyEvent) {
  // 只使用 Electron 正常的 Chromium 参数；不修改 ASAR、不开放调试端口或授权绕过。
  const child = spawn(binary, ['--user-data-dir=' + directory, '--disable-gpu'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  const stop = signal => { try { process.kill(-child.pid, signal); } catch { child.kill(signal); } };
  let errorOutput = '';
  child.stderr.on('data', chunk => { errorOutput = (errorOutput + chunk.toString()).slice(-6000); });
  let exited = false;
  const closed = new Promise(resolve => child.once('close', () => { exited = true; resolve(); }));
  let spawnError;
  child.once('error', error => { spawnError = error; });
  try {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      const entries = await logs(directory);
      const failed = entries.find(entry => ['app.startup-failed', 'window.load-failed', 'window.preload-error', 'window.renderer-gone'].includes(entry.event));
      assert.equal(failed, undefined, '最终应用启动失败：' + JSON.stringify(failed));
      if (entries.some(entry => entry.event === readyEvent)) return entries;
      assert.equal(exited, false, '最终应用提前退出：' + errorOutput);
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error('最终应用未在隔离目录记录就绪事件：' + readyEvent + '; ' + errorOutput);
  } finally {
    // 只结束本脚本新建的独立进程组（含渲染子进程），不按名称批量杀进程。
    if (!exited) stop('SIGTERM');
    await Promise.race([closed, new Promise(resolve => { const timer = setTimeout(() => { if (!exited) stop('SIGKILL'); resolve(); }, 5000); timer.unref(); })]);
    if (!exited) await closed;
  }
}

async function main() {
  assert.equal(process.platform, 'darwin');
  // 云端原生测试只允许在一次性 GitHub 托管环境运行，禁止误碰维护者的真实配置。
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const binary = path.resolve(process.argv[2]);
  const output = path.resolve(process.argv[3]);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'remix-native-mac-'));
  try {
    const missing = path.join(directory, 'missing');
    const missingEntries = await launch(binary, missing, 'auth.setup-ready');
    assert.equal(missingEntries.some(entry => entry.event === 'database.ready' || entry.event === 'window.loaded'), false,
      '未绑定不得先打开业务窗口或数据库');
    await assert.rejects(fs.access(path.join(missing, 'auth-server-binding.json')), { code: 'ENOENT' });
    const ready = path.join(directory, 'ready');
    await fs.mkdir(ready);
    const binding = JSON.stringify({ version: 1, url: 'https://auth.native.test' });
    await fs.writeFile(path.join(ready, 'auth-server-binding.json'), binding, { mode: 0o600 });
    const readyEntries = await launch(binary, ready, 'window.loaded');
    assert.equal(readyEntries.some(entry => entry.event === 'auth.setup-ready'), false);
    const database = readyEntries.find(entry => entry.event === 'database.ready');
    assert.ok(database, '最终应用数据库未完成初始化');
    assert.equal(await fs.readFile(path.join(ready, 'auth-server-binding.json'), 'utf8'), binding);
    const report = { status: 'passed', verifiedAt: new Date().toISOString(), executable: binary, platform: process.platform, arch: process.arch,
      nativeExecutable: true, isolatedChromiumUserData: true, missingBindingSetupReady: true,
      existingBindingLoginLoaded: true, databaseEngine: database.engine, existingBindingUnchanged: true,
      renderingMode: 'disable-gpu-cli-ci-only', setupCancelledByUser: 'not-tested-here', successfulNativeBinding: 'pending-human-https-acceptance',
      gatekeeper: 'not-tested', menuShortcuts: 'pending-human-acceptance', termination: 'owned-process-group-SIGTERM' };
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'native-app-startup.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  } catch (error) {
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'native-app-startup.json'), JSON.stringify({ status: 'failed',
      verifiedAt: new Date().toISOString(), platform: process.platform, arch: process.arch, reason: error.message }, null, 2) + '\n');
    throw error;
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
