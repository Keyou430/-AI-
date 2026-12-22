import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const scriptPath = path.resolve('scripts/referenceSettingsSmoke.cjs');
const source = fs.readFileSync(scriptPath, 'utf8');
const evidenceRoot = path.resolve('..', '.build-cache');

async function bootstrap(failure?: 'mkdir' | 'mkdtemp' | 'setPath') {
  const events = new EventEmitter();
  const operations: string[] = [];
  const directories: string[] = [];
  const prefixes: string[] = [];
  const removed: string[] = [];
  const errors: string[] = [];
  const exitCodes: number[] = [];
  let userData: string | undefined;
  let escaped: unknown;
  let timeout: (() => void) | undefined;
  const error = Object.assign(new Error(`fixture ${failure} failed`), { code: 'ENOENT' });
  const fakeFs = {
    mkdirSync(directory: string, options: { recursive: boolean }) {
      operations.push('mkdir');
      if (failure === 'mkdir') throw error;
      assert.equal(options.recursive, true);
      directories.push(directory);
    },
    mkdtempSync(prefix: string) {
      operations.push('mkdtemp');
      if (failure === 'mkdtemp') throw error;
      assert.ok(directories.includes(path.dirname(prefix)), '必须先创建临时目录的父目录');
      prefixes.push(prefix);
      return prefix + 'fixture';
    },
    rmSync(directory: string) { removed.push(directory); },
  };
  const app = {
    disableHardwareAcceleration() {},
    setPath(name: string, value: string) {
      operations.push('setPath');
      if (failure === 'setPath') throw error;
      assert.equal(name, 'userData');
      userData = value;
    },
    // 在 Electron 就绪之前暂停；这些回归只验证启动，不渲染界面或调用网络。
    whenReady: () => new Promise<void>(() => {}),
    on: events.on.bind(events),
    exit(code: number) { exitCodes.push(code); },
    quit() { events.emit('will-quit'); },
  };
  try {
    vm.runInNewContext(source, {
      require(name: string) {
        if (name === 'electron') return { app };
        if (name === 'node:fs') return fakeFs;
        return require(name);
      },
      __dirname: path.dirname(scriptPath),
      console: { log() {}, error: (value: unknown) => errors.push(String(value)) },
      setTimeout: (callback: () => void) => { timeout = callback; return 1; },
      clearTimeout() {},
      process: { exitCode: undefined },
    }, { filename: scriptPath });
  } catch (caught) {
    escaped = caught;
  }
  await new Promise(resolve => setImmediate(resolve));
  return { operations, directories, prefixes, removed, errors, exitCodes, userData, escaped, timeout };
}

test('界面验收复用 3.0 共享缓存，先创建父目录再创建隔离配置', async () => {
  const result = await bootstrap();
  assert.equal(result.escaped, undefined);
  assert.equal(result.directories[0], evidenceRoot);
  assert.equal(result.prefixes[0], path.join(evidenceRoot, 'reference-settings-data-'));
  assert.equal(result.userData, result.prefixes[0] + 'fixture');
  assert.deepEqual(result.operations.slice(0, 3), ['mkdir', 'mkdtemp', 'setPath']);
  assert.deepEqual(result.exitCodes, []);
});

for (const failure of ['mkdir', 'mkdtemp'] as const) {
  test(`界面验收 ${failure} 失败时受控退出，不逃逸为主进程异常`, async () => {
    const result = await bootstrap(failure);
    assert.equal(result.escaped, undefined, '初始化错误不能逃逸到 Electron 原生报错弹窗');
    assert.deepEqual(result.exitCodes, [1]);
    assert.equal(result.errors.length, 1);
    assert.ok(result.errors[0].includes(`fixture ${failure} failed`));
    assert.equal(result.userData, undefined);
    assert.deepEqual(result.removed, []);
  });
}

test('隔离配置创建后初始化失败，只清理该测试实例的临时目录', async () => {
  const result = await bootstrap('setPath');
  assert.equal(result.escaped, undefined);
  assert.deepEqual(result.exitCodes, [1]);
  assert.deepEqual(result.removed, [path.join(evidenceRoot, 'reference-settings-data-fixture')]);
});


test('界面验收超时主动清理隔离目录并以失败码退出', async () => {
  const result = await bootstrap();
  assert.ok(result.timeout);
  result.timeout();
  assert.deepEqual(result.exitCodes, [1]);
  assert.deepEqual(result.removed, [path.join(evidenceRoot, 'reference-settings-data-fixture')]);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /timed out/);
});
