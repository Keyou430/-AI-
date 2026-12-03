const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const report = { suite: 'mac-auth-setup', platform: process.platform, status: 'running', checks: {}, geometry: null };
const output = process.env.REMIX_SMOKE_OUTPUT;
function writeReport() {
  if (!output) return;
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'mac-auth-setup-smoke.json'), JSON.stringify(report, null, 2));
}
if (process.platform !== 'darwin') {
  report.status = 'skipped';
  report.reason = 'macOS only';
  writeReport();
  console.error('macOS 专项验收未执行：仅支持在 macOS 开发版 Electron 中运行。');
  process.exit(1);
}
const applicationPath = process.argv[2] && path.resolve(process.argv[2]);
if (!applicationPath || !applicationPath.endsWith('.asar') || !fs.existsSync(applicationPath)) {
  report.status = 'failed'; report.reason = 'app.asar required'; writeReport();
  console.error('请提供真实应用的 app.asar 路径。');
  process.exit(1);
}
const root = fs.mkdtempSync(path.join(process.cwd(), 'mac-auth-smoke-'));
const userData = path.join(root, 'userData');
fs.mkdirSync(userData);
app.setPath('userData', userData);
// 测试需要依次关闭多个窗口；不能让最后一个窗口关闭终止 Electron。
app.on('window-all-closed', () => {});
const config = path.join(root, 'config');
const device = path.join(root, 'device');
fs.mkdirSync(config); fs.mkdirSync(device);
fs.writeFileSync(path.join(config, 'auth-config.json'), JSON.stringify({ binding: 'installation' }));
const binding = path.join(device, 'auth-server-binding.json');
const originalFetch = globalThis.fetch;
const originalLink = fs.promises.link;
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/health') res.end(JSON.stringify({ success: true }));
  else if (req.url === '/v1/me') { res.statusCode = 401; res.end(JSON.stringify({ success: false, errorCode: 'AUTH_REQUIRED' })); }
  else { res.statusCode = 404; res.end('{}'); }
});
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  globalThis.fetch = originalFetch;
  fs.promises.link = originalLink;
  try { server.close(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true }); }
  catch { report.cleanupError = true; report.status = 'failed'; }
  try { writeReport(); } catch { report.status = 'failed'; process.exitCode = 1; }
}
process.once('exit', cleanup);
const timer = setTimeout(() => {
  report.status = 'failed'; report.reason = 'timeout'; cleanup(); app.exit(1);
}, 30000);
app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === 'https://auth.smoke.test'
      ? originalFetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, init)
      : originalFetch(input, init);
  };
  const { ensureMacAuthBinding } = require(path.join(applicationPath, 'dist-electron/services/macAuthSetup.js'));
  const { getMacBindingState, saveMacAuthBinding } = require(path.join(applicationPath, 'dist-electron/services/macAuthBinding.js'));
  let ready;
  const logger = { write: (_level, event) => { if (event === 'auth.setup-ready') ready(); } };
  async function open() {
    const loaded = new Promise(resolve => { ready = resolve; });
    const result = ensureMacAuthBinding(config, device, logger);
    await loaded;
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.getTitle() === '首次连接设置');
    assert.ok(window);
    assert.equal(await window.webContents.executeJavaScript('typeof window.electronAPI'), 'undefined');
    report.checks.noElectronAPI = true;
    return { window, result };
  }
  const submit = window => window.webContents.executeJavaScript(`(() => {
    document.querySelector('#url').value = 'https://auth.smoke.test';
    setTimeout(() => document.querySelector('#form').requestSubmit(), 25);
    return true;
  })()`);
  let current = await open();
  const invalid = await current.window.webContents.executeJavaScript("window.macAuthSetup.submit('http://invalid.test')");
  assert.equal(invalid.ok, false);
  assert.equal(fs.existsSync(binding), false);
  report.checks.invalidUrl = true;
  // 检查错误文案出现时的真实 DOM 边界，包含标题栏之外的内容区。
  report.geometry = await current.window.webContents.executeJavaScript(`(() => {
    document.querySelector('#error').textContent = '授权服务验证失败，请检查地址和服务状态';
    const elements = [...document.querySelectorAll('h1,p,label,input,button')];
    return { width: innerWidth, height: innerHeight, scrollHeight: document.documentElement.scrollHeight,
      elements: elements.map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }) };
  })()`);
  assert.ok(report.geometry.scrollHeight <= report.geometry.height);
  for (const rect of report.geometry.elements) assert.ok(rect.top >= 0 && rect.left >= 0 && rect.bottom <= report.geometry.height && rect.right <= report.geometry.width);
  report.checks.geometry = true;
  await current.window.webContents.executeJavaScript("setTimeout(() => document.querySelector('#cancel').click(), 25); true");
  assert.equal(await current.result, false);
  assert.equal(fs.existsSync(binding), false);
  report.checks.cancel = true;
  current = await open();
  await submit(current.window);
  assert.equal(await current.result, true);
  assert.equal(getMacBindingState(config, device), 'ready');
  report.checks.save = true;
  const before = fs.readFileSync(binding, 'utf8');
  await assert.rejects(saveMacAuthBinding(device, 'https://auth.smoke.test'));
  assert.equal(fs.readFileSync(binding, 'utf8'), before);
  report.checks.noOverwrite = true;
  globalThis.fetch = () => { throw new Error('unexpected fetch'); };
  assert.equal(await ensureMacAuthBinding(config, device, logger), true);
  report.checks.readyOffline = true;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === 'https://auth.smoke.test' ? originalFetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, init) : originalFetch(input, init);
  };
  fs.unlinkSync(binding);
  let linkStarted, releaseLink;
  const started = new Promise(resolve => { linkStarted = resolve; });
  const release = new Promise(resolve => { releaseLink = resolve; });
  fs.promises.link = async (...args) => { linkStarted(); await release; return originalLink(...args); };
  current = await open();
  await submit(current.window);
  await started;
  await current.window.webContents.executeJavaScript("window.macAuthSetup.cancel()");
  releaseLink();
  assert.equal(await current.result, true);
  assert.equal(getMacBindingState(config, device), 'ready');
  report.checks.cancelDuringCommit = true;
  fs.promises.link = originalLink;
  report.status = 'passed';
  console.log('macOS 授权设置专项验收通过');
}).then(() => {
  clearTimeout(timer); cleanup(); app.exit(report.status === 'passed' ? 0 : 1);
}).catch(error => {
  report.status = 'failed'; report.reason = error.name || 'Error';
  console.error('macOS 授权设置专项验收失败:', error.message);
  clearTimeout(timer); cleanup(); app.exit(1);
});
