import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAuthServer } from '../server/authServer';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRouting, ReferenceRole, ResolvedReferenceModel } from '../electron/services/referenceProviderTypes';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const wav = 'data:audio/wav;base64,' + Buffer.from('RIFF-test-only-wave-data').toString('base64');
const authOrigin = 'https://auth.example';
const assetOrigin = 'https://dashscope-result-test.oss-cn-beijing.aliyuncs.com';
function settings(): ReferenceRouting {
  const routing: ReferenceRouting = { active: { voice: '', frame: '', video: '' }, profiles: {} };
  for (const role of ['voice', 'frame', 'video'] as ReferenceRole[]) {
    const protocol = role === 'voice' ? 'dashscope-cosyvoice' : role === 'frame' ? 'dashscope-image' : 'dashscope-happywan';
    const p: ResolvedReferenceModel = { role, protocol, endpoint: 'https://' + role + '.cn-beijing.maas.aliyuncs.com', model: role === 'video' ? 'happywan' : role === 'voice' ? 'cosyvoice-v3.5-plus' : 'qwen-image-2.0-pro', apiKey: 'test-only-' + role + '-key' };
    const id = referenceProfileId(p); routing.active[role] = id; routing.profiles[id] = p;
  }
  return routing;
}

test('鉴权服务器不再承载视频业务接口和历史脚本接口', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-only-reference-'));
  const server = await createAuthServer({ dataDirectory: directory, adminPassword: 'Auth-only-test-12345' });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const login = await fetch(base + '/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Auth-only-test-12345' }) });
    const body = await login.json() as any; assert.equal(body.success, true);
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + body.token };
    assert.equal((await fetch(base + '/api/reference-video', { method: 'POST', headers, body: JSON.stringify({ op: 'capabilities' }) })).status, 404);
    assert.equal((await fetch(base + '/v1/reference-history', { headers })).status, 404);
    assert.equal((await fetch(base + '/v1/me', { headers })).status, 200);
    assert.equal((await fs.readdir(directory)).includes('reference-cloud.json'), false);
  } finally { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); await fs.rm(directory, { recursive: true, force: true }); }
});

test('正式桌面接线使用本地运行器，鉴权上下文不再提供业务 HTTP 调用', async () => {
  const main = await fs.readFile(path.resolve('electron/main.ts'), 'utf8');
  assert.ok(main.includes('createLocalReferenceRuntime'), '正式桌面尚未接入本地运行器');
  assert.doesNotMatch(main, /callConfiguredReference\(remote\.call/);
  const auth = await fs.readFile(path.resolve('electron/services/remoteAuthService.ts'), 'utf8');
  assert.doesNotMatch(auth, /fetch\(this\.baseUrl \+ '\/api\/reference-video'/);
});

test('客户端直连所选模型：音色、音频、画面、视频及重启恢复都不经过鉴权服务器', async t => {
  const { createLocalReferenceRuntime } = await import('../electron/services/referenceLocalRuntime');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network outside selected provider transport'); });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-local-runtime-'));
  const routing = settings();
  const network: Array<{ url: string; body?: any; authorization: string | null }> = [];
  let current = true;
  const fakeFetch = (async (input: any, init?: RequestInit) => {
    const url = String(input); const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    network.push({ url, body, authorization: new Headers(init?.headers).get('authorization') });
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    if (url.startsWith(assetOrigin)) {
      if (url.endsWith('.png')) return new Response(Buffer.from(png.split(',')[1], 'base64'), { headers: { 'Content-Type': 'image/png' } });
      if (url.endsWith('.wav')) return new Response(Buffer.from(wav.split(',')[1], 'base64'), { headers: { 'Content-Type': 'audio/wav' } });
      return new Response(Buffer.from('test-only-video-content'), { headers: { 'Content-Type': 'video/mp4' } });
    }
    if (url.includes('/tts/customization')) {
      if (body.input.action === 'create_voice') { assert.match(body.input.audio, /^data:audio\/wav;base64,/); return json({ output: { voice_id: 'fixture-provider-voice' } }); }
      return json({ output: { status: 'OK' } });
    }
    if (url.includes('/tts/SpeechSynthesizer')) return json({ output: { audio: { url: assetOrigin + '/audio.wav' } } });
    if (url.includes('/multimodal-generation/generation')) return json({ output: { choices: [{ message: { content: [{ image: assetOrigin + '/image.png' }] } }] } });
    if (url.includes('/video-generation/video-synthesis')) {
      assert.match(body.input.media[0].url, /^data:image\/png;base64,/);
      assert.match(body.input.media[1].url, /^data:audio\/wav;base64,/);
      return json({ output: { task_id: 'fixture-provider-task' } });
    }
    if (url.includes('/api/v1/tasks/')) return json({ output: { task_status: 'SUCCEEDED', video_url: assetOrigin + '/video.mp4' } });
    throw new Error('Unexpected destination: ' + new URL(url).origin);
  }) as typeof fetch;
  const options = { dataDirectory: directory, ownerId: 'fixture-alice', forbiddenOrigins: [authOrigin], fetch: fakeFetch, assertCurrent: () => { if (!current) throw new Error('session changed'); } };
  let runtime = createLocalReferenceRuntime(options);
  const call = (input: Record<string, unknown>) => runtime.call({ ...input, referenceRouting: routing });
  const paid = (op: string, requestId: string, extra: Record<string, unknown> = {}) => call({ op, requestId, costConfirmed: true, ...extra });
  try {
    await t.test('能力检查只读本地配置，不要求公网托管，也不回显密钥', async () => {
      const caps = await call({ op: 'capabilities' });
      assert.equal(caps.routingVersion, 1); assert.equal(caps.execution, 'local'); assert.equal(caps.mediaHost, true);
      assert.equal(network.length, 0); assert.equal(JSON.stringify(caps).includes('test-only-voice-key'), false);
    });
    for (const scope of ['portrait', 'voice']) await call({ op: 'consent.set', scope, granted: true, noticeVersion: 'reference-video-3', purpose: '本地流程测试', requestId: 'consent-' + scope });
    const voice = await paid('voice.enroll', 'voice-1', { audio: wav });
    const audio = await paid('shot.audio', 'audio-1', { voiceId: voice.voiceId, text: '严格使用用户提供的台词。' });
    const frame = await paid('shot.frame', 'frame-1', { imageDataUrls: [png, png], prompt: '参考人像和背景' });
    const submitted = await paid('shot.submit', 'submit-1', { audioAssetId: audio.assetId, frameAssetId: frame.assetId, riskConfirmed: true });
    const completed = await call({ op: 'shot.poll', shotId: submitted.shotId, requestId: 'poll-1' });
    assert.equal(completed.status, 'succeeded');
    const video = await call({ op: 'asset.get', assetId: completed.assetId });
    assert.match(String(video.content), /^data:application\/octet-stream;base64,/);
    assert.ok(network.length > 5); assert.ok(network.every(item => new URL(item.url).origin !== authOrigin));
    assert.ok(network.filter(item => item.url.startsWith(assetOrigin)).every(item => item.authorization === null));
    await t.test('重启后素材仍可读取，业务记录不保存 API Key 或内联媒体副本', async () => {
      runtime = createLocalReferenceRuntime(options);
      assert.match(String((await call({ op: 'asset.get', assetId: audio.assetId })).content), /^data:audio\/wav;base64,/);
      const files = await fs.readdir(directory, { recursive: true });
      for (const name of files.filter(name => String(name).endsWith('.json'))) {
        const value = await fs.readFile(path.join(directory, String(name)), 'utf8');
        assert.equal(value.includes('test-only-voice-key'), false); assert.equal(value.includes('data:audio/'), false); assert.equal(value.includes('data:image/'), false);
      }
    });
    await t.test('不同账号不能读取本地资产，登出后停止后续请求', async () => {
      const other = createLocalReferenceRuntime({ ...options, ownerId: 'fixture-bob' });
      await assert.rejects(other.call({ op: 'asset.get', assetId: audio.assetId, referenceRouting: routing }), /资产不存在/);
      current = false; const before = network.length;
      await assert.rejects(call({ op: 'capabilities' }), /session changed/); assert.equal(network.length, before); current = true;
    });
    await t.test('误把鉴权地址配成模型地址时拒绝发送内容和密钥', async () => {
      const profile = { role: 'video' as const, protocol: 'reference-v1' as const, endpoint: authOrigin, model: 'custom', apiKey: 'do-not-send' };
      const id = referenceProfileId(profile); const invalid: ReferenceRouting = { active: { voice: '', frame: '', video: id }, profiles: { [id]: profile } };
      const before = network.length; await assert.rejects(runtime.call({ op: 'capabilities', referenceRouting: invalid }), /鉴权/); assert.equal(network.length, before);
    });
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
