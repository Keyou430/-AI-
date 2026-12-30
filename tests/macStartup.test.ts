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
const directory = path.resolve('electron');
const compiled = ts.transpileModule(fs.readFileSync(path.join(directory, 'main.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

async function bootstrap(options: { platform?: string; packaged?: boolean; binding?: () => Promise<boolean>; development?: boolean } = {}) {
  const calls: string[] = [];
  const events = new EventEmitter();
  const windows: FakeWindow[] = [];
  const handlers = new Map<string, (...args: any[]) => any>();
  let template: unknown;
  let message = '';
  let startup: Promise<unknown> = Promise.resolve();
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      id: windows.length + 1, setWindowOpenHandler() {}, isDestroyed: () => false,
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
    });
    constructor(_config: unknown) { super(); windows.push(this); calls.push('window'); }
    isMinimized() { return false; }
    show() { calls.push('show'); }
    focus() { calls.push('focus'); }
    loadFile() {}
    loadURL() {}
    static getAllWindows() { return windows.filter(window => !window.closed); }
    closed = false;
  }
  const app = {
    isPackaged: options.packaged ?? true,
    commandLine: { hasSwitch: () => false },
    getPath: () => path.join(directory, 'isolated-test-data'), getVersion: () => 'test',
    whenReady: () => ({ then(callback: () => Promise<void>) { startup = Promise.resolve().then(callback); return startup; } }),
    requestSingleInstanceLock: () => true,
    on: events.on.bind(events), quit: () => calls.push('quit'), exit: () => calls.push('exit'),
  };
  class RuntimeLogger { write(_level: string, event: string) { calls.push(event); } }
  class ImageAssetLocationService { followsData() { return false; } activatePending() {} root() { return 'images'; } }
  class StorageLocationService { activatePending() { return 'data'; } get() { return { directory: 'data' }; } }
  class LocalSQLiteManager {
    constructor() { calls.push('database'); }
    async ensureInitialized() {} async getDatabaseInfo() { return { engine: 'test' }; }
  }
  const modules: Record<string, unknown> = {
    electron: { app, BrowserWindow: FakeWindow, ipcMain: { handle(channel: string, listener: (...args: any[]) => any) { handlers.set(channel, listener); } },
      dialog: { showErrorBox(_title: string, text: string) { message = text; } },
      Menu: { buildFromTemplate(value: unknown) { template = value; return value; }, setApplicationMenu(value: unknown) { template = value; } } },
    './services/runtimeLogger': { RuntimeLogger, installProcessErrorLogging() {} },
    './services/localProviderService': { LocalProviderService: class {} },
    './services/providerResetService': { ProviderResetService: class {} },
    './services/imageAssetLocation': { ImageAssetLocationService },
    './services/storageLocation': { StorageLocationService },
    './db/sqliteService': { LocalSQLiteManager },
    './services/imageTextDeletion': { recoverImageTextCleanup: async () => {} },
    './services/imageTextAssets': { ImageTextAssets: class {} },
    './services/imageTextIpc': { registerImageTextHandlers() {} },
    './services/remoteAuthService': { RemoteAuthService: class {} },
    './services/authError': { AuthError },
    './services/desktopAuth': { createDesktopAuth() { calls.push('auth'); return { logout: async () => { calls.push('logout'); } }; } },
    './services/macAuthSetup': { async ensureMacAuthBinding() { calls.push('binding'); return options.binding ? options.binding() : true; } },
  };
  vm.runInNewContext(compiled, {
    require(name: string) {
      if (Object.hasOwn(modules, name)) return modules[name];
      if (!name.startsWith('.')) return require(name);
      // 其余业务依赖只注册处理器，本组启动测试不执行生成或文件操作。
      return {};
    },
    exports: {}, __dirname: directory,
    process: { platform: options.platform ?? 'darwin', env: { NODE_ENV: options.development ? 'development' : 'production' }, versions: {} },
    performance, AbortController, AbortSignal,
  });
  await startup.catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  return { calls, windows, events, handlers, template, message };
}

test('Mac 正式包先完成绑定，再创建数据库、授权及业务窗口', async () => {
  const result = await bootstrap();
  assert.deepEqual(result.calls.filter(value => ['binding', 'database', 'auth', 'window'].includes(value)), ['binding', 'database', 'auth', 'window']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.template)), [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]);
});

test('Mac 取消首次设置不初始化数据库、账号或业务窗口', async () => {
  const result = await bootstrap({ binding: async () => false });
  assert.ok(result.calls.includes('quit'));
  for (const operation of ['database', 'auth', 'window']) assert.equal(result.calls.includes(operation), false);
});

test('Mac 损坏绑定拒绝启动，不给出 Windows 卸载清理提示', async () => {
  const result = await bootstrap({ binding: async () => { throw new AuthError('AUTH_CONFIG_INVALID', '不应透出的地址'); } });
  assert.ok(result.calls.includes('exit'));
  assert.equal(result.calls.includes('database'), false);
  assert.match(result.message, /本机连接重置/);
  assert.equal(result.message.includes('不应透出的地址'), false);
});

test('Windows 启动和开发版不增加 Mac 绑定步骤', async () => {
  const windows = await bootstrap({ platform: 'win32' });
  assert.equal(windows.calls.includes('binding'), false);
  assert.equal(windows.template, null);
  const development = await bootstrap({ packaged: false, development: true });
  assert.equal(development.calls.includes('binding'), false);
  assert.ok(development.calls.includes('window'));
});

test('Mac 关闭窗口退出会话，Dock 重开创建新窗口而非复用旧窗口', async () => {
  const result = await bootstrap();
  result.windows[0].closed = true;
  result.windows[0].emit('closed');
  assert.ok(result.calls.includes('logout'));
  result.events.emit('window-all-closed');
  assert.equal(result.calls.includes('quit'), false);
  result.events.emit('activate');
  assert.equal(result.windows.length, 2);
});
