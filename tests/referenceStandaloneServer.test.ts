import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http, { type Server } from 'node:http';
import { createAuthServer } from '../server/authServer';
import { createReferenceServer } from '../server/referenceServer';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';

const password = 'Standalone-test-only-12345';
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}
async function close(server?: Server) {
  if (!server?.listening) return;
  await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
}

test('独立视频服务复用原会话，不复制账号库、不扩大匿名权限', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-standalone-'));
  const authDirectory = path.join(directory, 'auth');
  const referenceDirectory = path.join(directory, 'reference');
  let auth: Server | undefined;
  let reference: Server | undefined;
  try {
    auth = await createAuthServer({ dataDirectory: authDirectory, adminPassword: password });
    const authOrigin = await listen(auth);
    const authCall = async (route: string, token?: string, input?: unknown) => {
      const response = await fetch(authOrigin + '/v1/' + route, {
        method: input === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: input === undefined ? undefined : JSON.stringify(input),
      });
      return { status: response.status, body: await response.json() as any };
    };
    const login = await authCall('login', undefined, { username: 'admin', password });
    assert.equal(login.status, 200);
    const token = login.body.token as string;
    reference = createReferenceServer({ dataDirectory: referenceDirectory, authOrigin, mediaOrigin: 'https://media.example.com' });
    const origin = await listen(reference);
    const call = async (input: unknown, bearer?: string) => {
      const response = await fetch(origin + '/api/reference-video', { method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
        body: JSON.stringify(input) });
      return { status: response.status, body: await response.json() as any };
    };

    await t.test('同一原登录令牌可握手，且不改写原账号数据库', async () => {
      const before = await fs.readFile(path.join(authDirectory, 'video-remix-history.sqlite'));
      const result = await call({ op: 'capabilities' }, token);
      assert.equal(result.status, 200);
      assert.equal(result.body.data.routingVersion, 1);
      assert.equal(result.body.data.mediaHost, true);
      assert.deepEqual(await fs.readFile(path.join(authDirectory, 'video-remix-history.sqlite')), before);
      assert.equal((await fs.readdir(referenceDirectory)).some(name => name.endsWith('.sqlite')), false);
      assert.equal(JSON.stringify(result.body).includes(token), false);
    });

    await t.test('匿名、伪造令牌和伪造 ownerId 都不能绕过原登录', async () => {
      for (const bearer of [undefined, 'invalid', '0'.repeat(64)]) {
        const result = await call({ op: 'capabilities', ownerId: login.body.user.id }, bearer);
        assert.equal(result.status, 401);
      }
    });

    await t.test('支持非百炼配置且不回显配置密钥', async () => {
      const profile = { role: 'video' as const, protocol: 'reference-v1' as const, endpoint: 'https://compatible.example/proxy', model: 'custom-video', apiKey: 'test-only-not-a-real-key' };
      const id = referenceProfileId(profile);
      const result = await call({ op: 'capabilities', referenceRouting: { active: { voice: '', frame: '', video: id }, profiles: { [id]: profile } } }, token);
      assert.equal(result.status, 200);
      assert.equal(result.body.data.models.video, 'custom-video');
      assert.equal(JSON.stringify(result.body).includes(profile.apiKey), false);
    });

    await t.test('支持超过旧代理 1MB 的请求，拒绝非对象 JSON', async () => {
      assert.equal((await call({ op: 'capabilities', padding: 'x'.repeat(1024 * 1024 + 1) }, token)).status, 200);
      assert.equal((await call([], token)).status, 400);
      const malformed = await fetch(origin + '/api/reference-video', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: '{' });
      assert.equal(malformed.status, 400);
    });

    await t.test('声明超过 32MiB 的上传在读取前被拒绝', async () => {
      const status = await new Promise<number>((resolve, reject) => {
        const request = http.request(origin + '/api/reference-video', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Length': 32 * 1024 * 1024 + 1 } }, response => {
          response.resume(); response.on('end', () => { resolve(response.statusCode!); request.destroy(); });
        });
        request.setTimeout(5000, () => request.destroy(new Error('upload timeout')));
        request.on('error', reject); request.end('{}');
      });
      assert.equal(status, 413);
    });

    await t.test('只暴露视频与素材路由，不建立第二套登录接口', async () => {
      assert.equal((await fetch(origin + '/health')).status, 200);
      assert.equal((await fetch(origin + '/v1/me')).status, 404);
      assert.equal((await fetch(origin + '/api/reference-assets/' + 'a'.repeat(64))).status, 404);
    });

    await t.test('原服务退出登录后，视频请求立即失效', async () => {
      assert.equal((await authCall('logout', token, {})).status, 200);
      assert.equal((await call({ op: 'capabilities' }, token)).status, 401);
    });

    await t.test('原认证服务不可用时拒绝继续操作', async () => {
      await close(auth);
      const result = await call({ op: 'capabilities' }, token);
      assert.equal(result.status, 503);
      assert.equal(result.body.errorCode, 'AUTH_UNAVAILABLE');
    });
  } finally {
    await close(reference); await close(auth); await fs.rm(directory, { recursive: true, force: true });
  }
});

test('拒绝把用户令牌发送到非本机、非根路径或带凭据的认证地址', () => {
  for (const authOrigin of ['https://external.example', 'http://localhost:3080', 'http://127.0.0.1:3080/path', 'http://user:pass@127.0.0.1:3080', 'http://127.0.0.1:3080/?q=1']) {
    assert.throws(() => createReferenceServer({ dataDirectory: '.', authOrigin }));
  }
});
