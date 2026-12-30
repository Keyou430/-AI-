import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { createGatewayServer } from '../web-live/gateway';

const jsonHeaders = { 'Content-Type': 'application/json' };
const token = 'token-for-test-123456789';

async function request(port: number, pathname: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: init.method || 'GET', headers: init.headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

function response(body: unknown, status = 200, headers: Record<string, string> = jsonHeaders): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

async function fixture(fetchImpl: typeof fetch = async () => response({ success: true }), authOrigin?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-web-gateway-'));
  await fs.mkdir(path.join(root, 'dist'), { recursive: true });
  await fs.writeFile(path.join(root, 'dist', 'index.html'), '<h1>live</h1>');
  await fs.writeFile(path.join(root, 'outside.txt'), 'outside');
  const runtime = createGatewayServer({ staticRoot: path.join(root, 'dist'), dataDirectory: path.join(root, 'runtime'), port: 0, fetchImpl, ...(authOrigin ? { authOrigin } : {}) });
  await new Promise<void>(resolve => runtime.server.once('listening', () => resolve()));
  return { root, runtime, port: runtime.address().port };
}

async function cleanup(f: Awaited<ReturnType<typeof fixture>>) { await f.runtime.close(); await fs.rm(f.root, { recursive: true, force: true }); }

async function seedLocalAsset(f: Awaited<ReturnType<typeof fixture>>, ownerId: string, id: string, content: string, kind = 'audio') {
  const directory = path.join(f.root, 'runtime', createHash('sha256').update(ownerId).digest('hex').slice(0,32));
  await fs.mkdir(directory, {recursive:true});
  await fs.writeFile(path.join(directory,'reference-cloud.json'), JSON.stringify({version:1,consents:{},assets:{[id]:{id,ownerId,kind,status:'ready',url:content}},voices:{},shots:{},idempotency:{}}));
}

test('状态端点可在未配置时访问，静态文件no-store且不开放CORS', async () => {
  const f = await fixture();
  try {
    const status = await request(f.port, '/live/status', { headers: { Host: `127.0.0.1:${f.port}` } });
    assert.equal(status.status, 200);
    assert.deepEqual(JSON.parse(status.body.toString()), { success: true, data: { authConfigured: false, historyConfigured: false } });
    assert.equal(status.headers['cache-control'], 'no-store');
    assert.equal(status.headers['access-control-allow-origin'], undefined);
    const page = await request(f.port, '/', { headers: { Host: `127.0.0.1:${f.port}` } });
    assert.equal(page.status, 200); assert.match(page.body.toString(), /live/); assert.equal(page.headers['cache-control'], 'no-store');
  } finally { await cleanup(f); }
});

test('Host、Origin和路径逃逸均被阻止', async () => {
  const f = await fixture();
  try {
    assert.equal((await request(f.port, '/', { headers: { Host: `evil.test:${f.port}` } })).status, 403);
    assert.equal((await request(f.port, '/', { headers: { Host: `127.0.0.1:${f.port}`, Origin: 'http://evil.test' } })).status, 403);
    assert.equal((await request(f.port, '/%2e%2e/outside.txt', { headers: { Host: `127.0.0.1:${f.port}` } })).status, 403);
  } finally { await cleanup(f); }
});

test('认证代理只放通白名单路径并使用redirect:error', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const f = await fixture(async (url, init) => { calls.push({ url: String(url), init }); return response({ success: true, user: { id: 'owner-1' }, token }); }, 'http://127.0.0.1');
  try {
    const login = await request(f.port, '/v1/login', { method: 'POST', headers: { Host: `127.0.0.1:${f.port}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'u', password: 'p' }) });
    assert.equal(login.status, 200); assert.equal(calls[0].init?.redirect, 'error');
    const blocked = await request(f.port, '/v1/users', { headers: { Host: `127.0.0.1:${f.port}` } });
    assert.equal(blocked.status, 404);
    const logout = await request(f.port, '/v1/logout', { method: 'POST', headers: { Host: `127.0.0.1:${f.port}`, Authorization: `Bearer ${token}` } });
    assert.equal(logout.status, 200);
  } finally { await cleanup(f); }
});

test('history仅使用本机记录，无本机库时返回空列表，不向鉴权端索取脚本', async () => {
  const calls:string[]=[];
  const f = await fixture(async (url) => {
    const pathname=new URL(String(url)).pathname; calls.push(pathname);
    assert.equal(pathname,'/v1/me'); return response({success:true,user:{id:'owner-real'}});
  }, 'http://127.0.0.1');
  try {
    const result=await request(f.port,'/live/history',{headers:{Host:'127.0.0.1:'+f.port,Authorization:'Bearer '+token}});
    assert.equal(result.status,200); assert.deepEqual(JSON.parse(result.body.toString()).data.items,[]); assert.deepEqual(calls,['/v1/me']);
  } finally {await cleanup(f);}
});

test('asset.get只输出受控媒体，拒绝外部origin和无ftyp MP4', async () => {
  const f = await fixture(async (url) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/v1/me') return response({ success: true, user: { id: 'owner-1' } });
    if (pathname === '/api/reference-video') return response({ success: true, data: { content: 'data:audio/wav;base64,UklGRg==' } });
    return response({ success: false, error: 'unexpected' }, 500);
  }, 'http://127.0.0.1');
  try {
    await seedLocalAsset(f, 'owner-1', 'asset-1', 'data:audio/wav;base64,UklGRg==');
    const ok = await request(f.port, '/live/asset/asset-1', { headers: { Host: `127.0.0.1:${f.port}`, Authorization: `Bearer ${token}` } });
    assert.equal(ok.status, 200); assert.equal(ok.headers['content-type'], 'audio/wav'); assert.equal(ok.body.length, 4);
  } finally { await cleanup(f); }

  const bad = await fixture(async url => {
    if (new URL(String(url)).pathname === '/v1/me') return response({ success: true, user: { id: 'owner-1' } });
    return response({ success: true, data: { content: 'data:video/mp4;base64,AAAA' } });
  }, 'http://127.0.0.1');
  try {
    await seedLocalAsset(bad, 'owner-1', 'asset-2', 'data:video/mp4;base64,AAAA', 'video');
    const result = await request(bad.port, '/live/asset/asset-2', { headers: { Host: `127.0.0.1:${bad.port}`, Authorization: `Bearer ${token}` } });
    assert.equal(result.status, 502);
  } finally { await cleanup(bad); }
});

test('未同意的录音操作在本机拒绝，鉴权端只收到身份校验', async () => {
  const calls:string[]=[];
  const f=await fixture(async url=>{calls.push(new URL(String(url)).pathname);return response({success:true,user:{id:'owner-1'}});},'http://127.0.0.1');
  try {
    const result=await request(f.port,'/api/reference-video',{method:'POST',headers:{Host:'127.0.0.1:'+f.port,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({op:'shot.audio',assetId:'recording-1',requestId:'a-1',costConfirmed:true})});
    assert.equal(result.status,400);assert.ok(calls.length>0);assert.ok(calls.every(route=>route==='/v1/me'));
  }finally{await cleanup(f);}
});
