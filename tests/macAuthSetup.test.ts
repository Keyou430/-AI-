import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import { AuthError } from '../electron/services/authError';

const require = createRequire(import.meta.url);
const source = ts.transpileModule(fs.readFileSync(path.resolve('electron/services/macAuthSetup.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function fixture(save: (directory: string, value: unknown, options: { signal: AbortSignal }) => Promise<void> = async () => {}, ready = false) {
  const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = Object.assign(new EventEmitter(), {
    handle(channel: string, handler: (...args: any[]) => any) { assert.equal(handlers.has(channel), false); handlers.set(channel, handler); },
    removeHandler(channel: string) { handlers.delete(channel); },
  });
  const windows: FakeWindow[] = [];
  class FakeWindow extends EventEmitter {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {}, session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }, setWindowOpenHandler() {},
    });
    constructor(readonly options: any) { super(); windows.push(this); }
    isDestroyed() { return this.destroyed; }
    show() {}
    destroy() { this.destroyed = true; this.emit('closed'); }
    async loadURL() { this.webContents.emit('did-finish-load'); }
  }
  const exported: any = {};
  vm.runInNewContext(source, {
    exports: exported, __dirname: path.resolve('electron/services'),
    require(name: string) {
      if (name === 'electron') return { BrowserWindow: FakeWindow, ipcMain: ipc };
      if (name === './macAuthBinding') return { getMacBindingState: () => ready ? 'ready' : 'missing', saveMacAuthBinding: save };
      if (name === './authError') return { AuthError };
      return require(name);
    }, AbortController, setTimeout, clearTimeout,
  });
  const result: Promise<boolean> = exported.ensureMacAuthBinding('config', 'device');
  const event = () => ({ sender: windows[0].webContents, senderFrame: windows[0].webContents.mainFrame });
  return { handlers, ipc, windows, result, event };
}

test('设置窗口只有独立沙箱与两个专用 IPC；不接受其他窗口或子 frame', async () => {
  let calls = 0;
  const f = fixture(async () => { calls++; });
  const options = f.windows[0].options.webPreferences;
  assert.equal(options.sandbox, true);
  assert.equal(options.contextIsolation, true);
  assert.equal(options.nodeIntegration, false);
  assert.equal(options.partition.startsWith('persist:'), false);
  assert.deepEqual([...f.handlers.keys()].sort(), ['mac-setup:bind', 'mac-setup:cancel']);
  const bind = f.handlers.get('mac-setup:bind')!;
  assert.equal((await bind({ sender: {}, senderFrame: {} }, 'https://test.invalid')).ok, false);
  assert.equal((await bind({ ...f.event(), senderFrame: {} }, 'https://test.invalid')).ok, false);
  assert.equal(calls, 0);
  await f.handlers.get('mac-setup:cancel')!(f.event());
  assert.equal(await f.result, false);
  assert.equal(f.handlers.size, 0);
  assert.equal(f.ipc.listenerCount('mac-setup:bind'), 0);
});

test('首次提交处理中拒绝重复调用，成功响应送达后才确认销毁窗口', async () => {
  let complete!: () => void;
  let calls = 0;
  const f = fixture(async () => { calls++; await new Promise<void>(resolve => { complete = resolve; }); });
  const bind = f.handlers.get('mac-setup:bind')!;
  const pending = bind(f.event(), 'https://test.invalid');
  assert.equal((await bind(f.event(), 'https://other.invalid')).ok, false);
  assert.equal(calls, 1);
  complete();
  assert.equal((await pending).ok, true);
  assert.equal(f.windows[0].destroyed, false);
  f.ipc.emit('mac-setup:bind', f.event());
  assert.equal(await f.result, true);
  assert.equal(f.windows[0].destroyed, true);
  assert.equal(f.handlers.size, 0);
});

test('取消探测中止保存并清理处理器，原始错误不暴露到页面', async () => {
  const f = fixture(async (_directory, _value, { signal }) => {
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('PRIVATE_UPSTREAM_BODY')), { once: true }));
  });
  const pending = f.handlers.get('mac-setup:bind')!(f.event(), 'https://test.invalid');
  await f.handlers.get('mac-setup:cancel')!(f.event());
  const response = await pending;
  assert.equal(response.ok, false);
  assert.equal(response.message.includes('PRIVATE_UPSTREAM_BODY'), false);
  assert.equal(await f.result, false);
  assert.equal(f.handlers.size, 0);
});

test('原子保存已成功时迟到取消不把完整绑定判为失败', async () => {
  let complete!: () => void;
  const f = fixture(async () => new Promise<void>(resolve => { complete = resolve; }));
  const pending = f.handlers.get('mac-setup:bind')!(f.event(), 'https://test.invalid');
  await f.handlers.get('mac-setup:cancel')!(f.event());
  complete();
  assert.equal((await pending).ok, true);
  f.ipc.emit('mac-setup:bind', f.event());
  assert.equal(await f.result, true);
});

test('已有合法配置直接返回，不创建窗口或预登录 IPC', async () => {
  const f = fixture(async () => { throw new Error('unexpected network'); }, true);
  assert.equal(await f.result, true);
  assert.equal(f.windows.length, 0);
  assert.equal(f.handlers.size, 0);
});
