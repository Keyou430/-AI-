import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getMacBindingState, saveMacAuthBinding } from '../electron/services/macAuthBinding';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-binding-'));
  const config = path.join(root, 'config'); const device = path.join(root, 'device');
  await fs.mkdir(config); await fs.mkdir(device);
  await fs.writeFile(path.join(config, 'auth-config.json'), JSON.stringify({ binding: 'installation' }));
  return { root, config, device, file: path.join(device, 'auth-server-binding.json'), dispose: () => fs.rm(root, { recursive: true, force: true }) };
}
const okFetch: typeof fetch = async (input, init) => {
  assert.equal(init?.redirect, 'error'); assert.equal(init?.method, 'GET');
  assert.equal(new Headers(init?.headers).has('authorization'), false);
  return String(input).endsWith('/health')
    ? new Response(JSON.stringify({ success: true }), { status: 200 })
    : new Response(JSON.stringify({ success: false, errorCode: 'AUTH_REQUIRED' }), { status: 401 });
};

test('状态区分缺失、损坏、合法绑定及旧配置', async () => {
  const f = await fixture();
  try {
    assert.equal(getMacBindingState(f.config, f.device), 'missing');
    for (const content of ['{', '{}', JSON.stringify({ version: 2, url: 'https://example.com' }), JSON.stringify({ version: 1, url: 'http://example.com' })]) {
      await fs.writeFile(f.file, content); assert.throws(() => getMacBindingState(f.config, f.device), { code: 'AUTH_CONFIG_INVALID' });
    }
    await fs.writeFile(f.file, JSON.stringify({ version: 1, url: 'https://example.com/' }));
    assert.equal(getMacBindingState(f.config, f.device), 'ready');
    await fs.writeFile(path.join(f.config, 'auth-config.json'), JSON.stringify({ url: 'https://old.example.com' }));
    assert.equal(getMacBindingState(f.config, f.device), 'ready');
    await fs.writeFile(path.join(f.config, 'auth-config.json'), '{');
    assert.throws(() => getMacBindingState(f.config, f.device), { code: 'AUTH_CONFIG_INVALID' });
  } finally { await f.dispose(); }
});

test('拒绝不合法地址且不探测', async () => {
  const f = await fixture();
  try {
    for (const url of [null, 1, {}, '', 'http://example.com', 'https://u:p@example.com', 'https://example.com/a', 'https://example.com/?x=1', 'https://example.com/#x', 'https://example.com/?', 'https://example.com/#']) {
      await assert.rejects(saveMacAuthBinding(f.device, url, { fetch: () => { throw new Error('unexpected'); } }), { code: 'AUTH_CONFIG_INVALID' });
    }
  } finally { await f.dispose(); }
});

test('验证服务并排他保存，重复或并发保存不覆盖', async () => {
  const f = await fixture();
  try {
    const results = await Promise.allSettled([saveMacAuthBinding(f.device, 'https://example.com/', { fetch: okFetch }), saveMacAuthBinding(f.device, 'https://other.example.com', { fetch: okFetch })]);
    assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
    const original = await fs.readFile(f.file, 'utf8');
    assert.deepEqual(Object.keys(JSON.parse(original)).sort(), ['url', 'version']);
    await assert.rejects(saveMacAuthBinding(f.device, 'https://new.example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_EXISTS' });
    assert.equal(await fs.readFile(f.file, 'utf8'), original);
  } finally { await f.dispose(); }
});

test('探测严格校验状态、类型、错误码、正文大小及重定向', async () => {
  const f = await fixture();
  try {
    const responses = [
      () => new Response('{"success":true}', { status: 201 }),
      () => new Response('{"success":"true"}', { status: 200 }),
      () => new Response('x'.repeat(16385), { status: 200 }),
      () => { throw new Error('secret remote body'); },
      (url: string) => url.endsWith('/health') ? new Response('{"success":true}') : new Response('{"success":false,"errorCode":"OTHER"}', { status: 401 }),
      (url: string) => url.endsWith('/health') ? new Response('{"success":true}') : new Response('{"success":0,"errorCode":"AUTH_REQUIRED"}', { status: 401 }),
      (url: string) => url.endsWith('/health') ? new Response('{"success":true}') : new Response('{"success":false,"errorCode":"AUTH_REQUIRED"}', { status: 200 }),
      () => new Response('', { status: 302, headers: { location: 'https://other.example.com' } }),
    ];
    for (const response of responses) {
      await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: async input => response(String(input)) }), (e: any) => e.code && !e.message.includes('secret remote body'));
    }
    await assert.rejects(fs.stat(f.file), { code: 'ENOENT' });
  } finally { await f.dispose(); }
});

test('取消、超时和写入失败不会留下绑定', async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    const pending = saveMacAuthBinding(f.device, 'https://example.com', { signal: controller.signal, fetch: async () => new Promise(() => {}) });
    controller.abort(); await assert.rejects(pending, { code: 'AUTH_BINDING_CANCELLED' });
    const start = Date.now();
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: async () => new Promise(() => {}) }), { code: 'AUTH_BINDING_TIMEOUT' });
    assert.ok(Date.now() - start < 10000);
    await assert.rejects(saveMacAuthBinding(path.join(f.root, 'absent'), 'https://example.com', { fetch: okFetch }));
    await assert.rejects(fs.stat(f.file), { code: 'ENOENT' });
  } finally { await f.dispose(); }
});

test('写入及 fsync 失败只清理本次创建的文件', async (t) => {
  const f = await fixture();
  const originalOpen = fs.open;
  try {
    for (const failure of ['writeFile', 'sync'] as const) {
      const mocked = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        const handle = await originalOpen(...args);
        t.mock.method(handle, failure, async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
        return handle;
      });
      await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_WRITE_FAILED' });
      mocked.mock.restore();
      await assert.rejects(fs.stat(f.file), { code: 'ENOENT' });
      assert.deepEqual(await fs.readdir(f.device), []);
    }
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test('已有符号链接不能被覆盖，包括悬空链接', async (t) => {
  const f = await fixture();
  try {
    const target = path.join(f.root, 'target'); await fs.writeFile(target, 'keep');
    try { await fs.symlink(target, f.file, 'file'); }
    catch (error) { if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) { t.skip('系统不允许创建符号链接'); return; } throw error; }
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_EXISTS' });
    assert.equal(await fs.readFile(target, 'utf8'), 'keep');
    await fs.unlink(target);
    assert.throws(() => getMacBindingState(f.config, f.device), { code: 'AUTH_CONFIG_INVALID' });
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_EXISTS' });
  } finally { await f.dispose(); }
});

test('未知绑定模式不能作为旧配置', async () => {
  const f = await fixture();
  try {
    for (const binding of ['unknown', null, false]) {
      await fs.writeFile(path.join(f.config, 'auth-config.json'), JSON.stringify({ binding, url: 'https://example.com' }));
      assert.throws(() => getMacBindingState(f.config, f.device), { code: 'AUTH_CONFIG_INVALID' });
    }
  } finally { await f.dispose(); }
});

test('提交失败和竞态保留目标并清理临时文件', async (t) => {
  const f = await fixture();
  try {
    let mocked = t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_WRITE_FAILED' });
    assert.deepEqual(await fs.readdir(f.device), []);
    mocked.mock.restore();
    mocked = t.mock.method(fs, 'link', async () => {
      await fs.writeFile(f.file, 'existing');
      throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    });
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch }), { code: 'AUTH_BINDING_EXISTS' });
    assert.equal(await fs.readFile(f.file, 'utf8'), 'existing');
    assert.deepEqual(await fs.readdir(f.device), ['auth-server-binding.json']);
  } finally { t.mock.restoreAll(); await f.dispose(); }
});

test('写入阶段取消时清理临时文件，提交成功后取消仍保留绑定', async (t) => {
  const f = await fixture(); const originalOpen = fs.open; const originalLink = fs.link;
  try {
    const controller = new AbortController();
    const mocked = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args); const write = handle.writeFile.bind(handle);
      t.mock.method(handle, 'writeFile', async (...writeArgs: Parameters<typeof handle.writeFile>) => { await write(...writeArgs); controller.abort(); });
      return handle;
    });
    await assert.rejects(saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch, signal: controller.signal }), { code: 'AUTH_BINDING_CANCELLED' });
    assert.deepEqual(await fs.readdir(f.device), []); mocked.mock.restore();
    const afterLink = new AbortController();
    t.mock.method(fs, 'link', async (...args: Parameters<typeof fs.link>) => { await originalLink(...args); afterLink.abort(); });
    await saveMacAuthBinding(f.device, 'https://example.com', { fetch: okFetch, signal: afterLink.signal });
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, 'utf8')), { version: 1, url: 'https://example.com' });
    assert.deepEqual(await fs.readdir(f.device), ['auth-server-binding.json']);
  } finally { t.mock.restoreAll(); await f.dispose(); }
});
