// Run with: npx electron scripts/referenceSettingsSmoke.cjs
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const sourceRoot = path.resolve(__dirname, '..');
const evidenceRoot = path.resolve(sourceRoot, '..', '.build-cache');
const cacheRoot = path.join(evidenceRoot, 'reference-settings-smoke');
const harnessRoot = path.join(cacheRoot, 'harness');
const distRoot = path.join(cacheRoot, 'dist');
let dataRoot;
const secret = 'fixture-reference-secret-' + randomUUID();
const requests = [];
const ipcCalls = [];
let window;
let service;
let completed = false;
let timer;

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function fixtureStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from('fixture:' + Buffer.from(value, 'utf8').toString('base64'), 'utf8'),
    decryptString: value => Buffer.from(value.toString('utf8').slice('fixture:'.length), 'base64').toString('utf8'),
  };
}

async function buildHarness() {
  await fsp.rm(cacheRoot, { recursive: true, force: true });
  fs.mkdirSync(harnessRoot, { recursive: true });
  const rel = file => path.relative(harnessRoot, file).replaceAll('\\', '/');
  const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ProviderSettingsForm } from '${rel(path.join(sourceRoot, 'src/components/ProviderSettingsForm.tsx'))}';
import { ToastProvider } from '${rel(path.join(sourceRoot, 'src/components/ui/Toast.tsx'))}';
import { useAuthStore } from '${rel(path.join(sourceRoot, 'src/store/useAuthStore.ts'))}';
import '${rel(path.join(sourceRoot, 'src/index.css'))}';
useAuthStore.setState({ user: { id: 'smoke-user', username: 'smoke', displayName: 'UI Smoke', role: 'admin', isActive: true, createdAt: new Date(0).toISOString(), lastLoginAt: null }, initialized: true, needsSetup: false, mode: 'local', error: null });
createRoot(document.getElementById('root')).render(<ToastProvider><main className="settings-page h-screen overflow-y-auto"><ProviderSettingsForm /></main></ToastProvider>);
`;
  writeFile(path.join(harnessRoot, 'entry.tsx'), entry);
  writeFile(path.join(harnessRoot, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><title>Reference settings smoke</title></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
  const { build } = await import('vite');
  await build({
    root: harnessRoot, configFile: path.join(sourceRoot, 'vite.config.ts'), base: './',
    // 临时入口位于源码外，复用现有依赖及样式配置，不安装第二份依赖。
    resolve: { alias: { react: path.dirname(require.resolve('react/package.json')), 'react-dom': path.dirname(require.resolve('react-dom/package.json')) } },
    css: { postcss: sourceRoot },
    build: { outDir: distRoot, emptyOutDir: true, sourcemap: false },
  });
}

function makeReference() {
  const endpoint = 'https://reference.example.com/v1';
  return {
    voice: { protocol: 'dashscope-cosyvoice', endpoint, model: 'initial-voice-model', credentialSource: 'own', apiKey: secret },
    frame: { protocol: 'dashscope-image', endpoint, model: 'initial-frame-model', credentialSource: 'voice' },
    video: { protocol: 'dashscope-wan-s2v', endpoint, model: 'initial-video-model', credentialSource: 'voice' },
  };
}

function initialConfig() {
  return {
    llmBaseUrl: 'https://llm.example.com/v1', llmModel: 'text-model-must-survive', llmApiKey: 'fixture-llm-secret',
    videoParserEndpoint: '', videoParserProvider: 'custom', imageProtocol: 'agnes', imageEndpoint: 'https://image.example.com/v1', imageModel: 'image-fixture-model', imageApiKey: 'fixture-image-secret', reference: makeReference(),
  };
}

function createPreload() {
  const preload = path.join(cacheRoot, 'preload.cjs');
  writeFile(preload, `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
  getProviderSettings: () => ipcRenderer.invoke('smoke:providers:get'),
  saveProviderModule: input => ipcRenderer.invoke('smoke:providers:save-module', input),
  testProviderModule: input => ipcRenderer.invoke('smoke:providers:test-module', input),
  resetProviderSettings: () => ipcRenderer.invoke('smoke:providers:reset'),
});
`);
  return preload;
}

function installIpc() {
  require('tsx/cjs');
  const { LocalProviderService } = require(path.join(sourceRoot, 'electron/services/localProviderService.ts'));
  const { ipcMain } = require('electron');
  service = new LocalProviderService(dataRoot, fixtureStorage());
  service.save(initialConfig());
  ipcMain.handle('smoke:providers:get', () => ({ success: true, config: service.publicSettings() }));
  ipcMain.handle('smoke:providers:save-module', (_event, input) => { ipcCalls.push({ name: 'save-module', input }); return { success: true, config: service.saveModule(input.module, input.config) }; });
  ipcMain.handle('smoke:providers:test-module', (_event, input) => { ipcCalls.push({ name: 'test-module', input }); return { success: true, message: 'local test IPC' }; });
  ipcMain.handle('smoke:providers:reset', () => ({ success: true, config: service.reset() }));
}

async function waitFor(expression, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for: ' + expression);
}

async function runBrowserChecks() {
  await waitFor("document.querySelectorAll('form[data-provider-module]').length === 4");
  const overview = await window.webContents.executeJavaScript(`({
    modules: Array.from(document.querySelectorAll('form[data-provider-module]')).map(form => form.dataset.providerModule),
    roles: ['voice', 'frame', 'video'].map(role => Boolean(document.querySelector('[aria-labelledby="reference-' + role + '-title"]'))),
    referenceSelects: document.querySelectorAll('form[data-provider-module="reference"] select').length,
    referenceInputs: document.querySelectorAll('form[data-provider-module="reference"] input').length,
  })`);
  assert.deepEqual(overview.modules, ['llm', 'extraction', 'image', 'reference']);
  assert.deepEqual(overview.roles, [true, true, true]);
  assert.equal(overview.referenceSelects, 6);
  assert.equal(overview.referenceInputs, 9);

  const prefills = await window.webContents.executeJavaScript("(async () => {\n    const section = role => document.querySelector('[aria-labelledby=reference-' + role + '-title]');\n    const value = role => section(role).querySelector('input[type=url]').value;\n    const before = ['voice', 'frame', 'video'].map(value);\n    for (const role of ['voice', 'frame']) {\n      Array.from(section(role).querySelectorAll('button')).find(button => button.textContent.trim() === '恢复默认').click();\n      await new Promise(resolve => setTimeout(resolve, 0));\n    }\n    return { before, after: ['voice', 'frame'].map(value), video: { endpoint: value('video'), model: section('video').querySelector('input').value, protocol: section('video').querySelector('select').value } };\n  })()");
  assert.deepEqual(prefills.before, Array(3).fill('https://reference.example.com/v1'), '已有地址必须原样保留');
  assert.deepEqual(prefills.after, Array(2).fill(''), '恢复默认后地址应为空，不能自动填入百炼域名');
  assert.deepEqual(prefills.video, { endpoint: 'https://reference.example.com/v1', model: 'initial-video-model', protocol: 'dashscope-wan-s2v' }, '前两项恢复默认不得修改视频配置');


  await window.webContents.executeJavaScript(`(async () => {
    const data = {
      voice: { protocol: 'dashscope-cosyvoice', source: 'own', endpoint: 'https://reference.example.com/v1', model: 'voice-any-compatible-id' },
      frame: { protocol: 'dashscope-image', source: 'voice', endpoint: 'https://reference.example.com/v1', model: 'frame-any-compatible-id' },
      video: { protocol: 'dashscope-wan-s2v', source: 'voice', endpoint: 'https://reference.example.com/v1', model: 'video-any-compatible-id' },
    };
    const setInput = (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    for (const [role, values] of Object.entries(data)) {
      const section = document.querySelector('[aria-labelledby="reference-' + role + '-title"]');
      const selects = section.querySelectorAll('select');
      const inputs = section.querySelectorAll('input');
      selects[0].value = values.protocol;
      selects[0].dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      setInput(inputs[0], values.model);
      await settle();
      setInput(inputs[1], values.endpoint);
      await settle();
      selects[1].value = values.source;
      selects[1].dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    }
    return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 250));

  const referenceForm = '[data-provider-module="reference"]';
  await window.webContents.executeJavaScript(`document.querySelector('${referenceForm} button[type="submit"]').click()`);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(ipcCalls.some(call => call.name === 'save-module' && call.input.module === 'reference'), 'reference save IPC was not called');
  const saved = service.publicSettings();
  assert.equal(saved.llmModel, 'text-model-must-survive');
  assert.equal(saved.reference.voice.model, 'voice-any-compatible-id');
  assert.equal(saved.reference.frame.model, 'frame-any-compatible-id');
  assert.equal(saved.reference.video.model, 'video-any-compatible-id');
  assert.equal(JSON.stringify(saved).includes(secret), false);
  assert.equal(JSON.stringify(saved).includes('fixture-llm-secret'), false);
  assert.equal(JSON.stringify(saved).includes('fixture-image-secret'), false);

  const passwordValues = await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('input[type=password]')).map(input => input.value)");
  assert.ok(passwordValues.every(value => value === ''), 'a secret was echoed after save');

  const beforeTestCalls = ipcCalls.length;
  const referenceButtons = await window.webContents.executeJavaScript(`Array.from(document.querySelector('${referenceForm}').querySelectorAll('button')).map(button => button.textContent)`);
  assert.ok(referenceButtons.length >= 2);
  await window.webContents.executeJavaScript(`Array.from(document.querySelector('${referenceForm}').querySelectorAll('button')).find(button => button.textContent.trim() === '检查配置（不生成）').click()`);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(ipcCalls.slice(beforeTestCalls).filter(call => call.name === 'test-module').length, 1);
  assert.equal(requests.length, 0, 'external request observed');

  window.setContentSize(1440, 1400);
  await window.webContents.executeJavaScript("document.querySelector('[data-provider-module=reference]').scrollIntoView()");
  await new Promise(resolve => setTimeout(resolve, 250));
  fs.writeFileSync(path.join(evidenceRoot, 'reference-settings-desktop.png'), (await window.webContents.capturePage()).toPNG());
  window.setContentSize(390, 844);
  await window.webContents.executeJavaScript("document.querySelector('[data-provider-module=reference]').scrollIntoView()");
  await new Promise(resolve => setTimeout(resolve, 250));
  fs.writeFileSync(path.join(evidenceRoot, 'reference-settings-mobile.png'), (await window.webContents.capturePage()).toPNG());
  return { overview, prefills, saved: { llmModel: saved.llmModel, reference: saved.reference }, ipcCalls: ipcCalls.map(call => call.name), externalRequests: requests.length };
}

async function main() {
  // 目录初始化放在受控 Promise 内，失败只写日志并退出，不触发 Electron 原生异常弹窗。
  fs.mkdirSync(evidenceRoot, { recursive: true });
  dataRoot = fs.mkdtempSync(path.join(evidenceRoot, 'reference-settings-data-'));
  app.disableHardwareAcceleration();
  app.setPath('userData', dataRoot);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => { requests.push(details.url); callback({ cancel: true }); });
  globalThis.fetch = async () => { throw new Error('Network disabled by referenceSettingsSmoke'); };
  installIpc();
  await buildHarness();
  window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { preload: createPreload(), contextIsolation: true, sandbox: false } });
  await window.loadFile(path.join(distRoot, 'index.html'));
  const result = await runBrowserChecks();
  fs.writeFileSync(path.join(evidenceRoot, 'reference-settings-smoke.json'), JSON.stringify({ success: true, ...result }, null, 2), 'utf8');
  console.log(JSON.stringify({ success: true, evidence: evidenceRoot, desktop: path.join(evidenceRoot, 'reference-settings-desktop.png'), mobile: path.join(evidenceRoot, 'reference-settings-mobile.png') }));
  completed = true;
}

function cleanupData() {
  if (!dataRoot) return;
  const target = path.resolve(dataRoot);
  if (path.dirname(target) !== evidenceRoot || !path.basename(target).startsWith('reference-settings-data-')) return;
  try { fs.rmSync(target, { recursive: true, force: true }); } catch {}
}

function fail(error) {
  console.error(error?.stack || error);
  clearTimeout(timer);
  window?.close();
  // app.exit 不触发 will-quit，失败与超时必须主动清理自己的临时配置。
  cleanupData();
  app.exit(1);
}

app.on('will-quit', () => {
  if (!completed) process.exitCode = 1;
  cleanupData();
});

timer = setTimeout(() => fail(new Error('reference settings smoke timed out')), 120000);
main().then(() => { clearTimeout(timer); window?.close(); app.quit(); }).catch(fail);
