import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DashScopeReferenceProvider, ReferenceCloudService, type ReferenceProvider } from '../server/referenceCloud';

const audio = 'data:audio/wav;base64,UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
class MockProvider implements ReferenceProvider {
  configured = true; enrollCalls = 0; submitCalls = 0; deleteCalls = 0;
  constructor(public name: 'cosyvoice' | 'wan') {}
  async enrollVoice() { this.enrollCalls++; return { providerId: 'cloud-voice-1', status: 'OK' as const }; }
  async deleteVoice() { this.deleteCalls++; }
  async previewVoice() { return { assetUrl: 'https://dashscope-result-test.oss-cn-beijing.aliyuncs.com/audio.wav' }; }
  async submitShot() { this.submitCalls++; return { taskId: 'cloud-task-1' }; }
  async pollShot() { return { status: 'succeeded' as const, assetUrl: 'https://dashscope-result-test.oss-cn-beijing.aliyuncs.com/video.mp4' }; }
}
function host() { return { configured: true, put: (_owner: string, _scope: 'portrait' | 'voice', data: string) => 'https://media.example/api/reference-assets/token-' + Buffer.byteLength(data), revoke() {} }; }
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-cloud-'));
  const cosyvoice = new MockProvider('cosyvoice'); const wan = new MockProvider('wan');
  const service = new ReferenceCloudService({ dataDirectory: directory, mediaHost: host(), providers: [cosyvoice, wan], generateFrame: async () => 'https://dashscope-result-test.oss-cn-beijing.aliyuncs.com/frame.png', downloadAsset: async (_url, kind) => kind === 'audio' ? audio : kind === 'image' ? image : 'data:video/mp4;base64,AAAA' });
  return { service, cosyvoice, wan, dispose: () => fs.rm(directory, { recursive: true, force: true }) };
}
async function consent(service: ReferenceCloudService, scope: 'portrait' | 'voice', requestId: string) { return service.execute('user-a', { op: 'consent.set', scope, granted: true, noticeVersion: 'reference-video-3', purpose: '测试用途', requestId }); }

test('同意和成本确认缺失时拒绝', async () => { const f = await fixture(); try { const result = await f.service.execute('user-a', { op: 'shot.frame', imageDataUrls: [image], prompt: 'test', requestId: 'frame-1' }); assert.equal(result.success, false); if (!result.success) assert.equal(result.error.code, 'COST_CONFIRMATION_REQUIRED'); } finally { await f.dispose(); } });
test('shot.frame 真实调用多图生成并返回托管资产', async () => { const f = await fixture(); try { await consent(f.service, 'portrait', 'portrait-1'); const result = await f.service.execute('user-a', { op: 'shot.frame', imageDataUrls: [image, image], prompt: '保持人物身份一致', requestId: 'frame-1', costConfirmed: true }); assert.equal(result.success, true); if (result.success) assert.match(String(result.data.content), /^https:\/\/media\.example/); } finally { await f.dispose(); } });
test('shot.audio 的 voiceId+text 路径真实调用 CosyVoice，dataUrl 路径只托管已有录音', async () => { const f = await fixture(); try { await consent(f.service, 'voice', 'voice-consent'); const voice = await f.service.execute('user-a', { op: 'voice.enroll', audio, requestId: 'enroll-1', costConfirmed: true }); assert.equal(voice.success, true); const synthesized = await f.service.execute('user-a', { op: 'shot.audio', voiceId: (voice as any).data.voiceId, text: '你好', requestId: 'audio-1', costConfirmed: true }); assert.equal(synthesized.success, true); if (synthesized.success) assert.equal(synthesized.data.synthesized, true); const uploaded = await f.service.execute('user-a', { op: 'shot.audio', dataUrl: audio, requestId: 'audio-2', costConfirmed: true }); assert.equal(uploaded.success, true); if (uploaded.success) assert.equal(uploaded.data.synthesized, false); } finally { await f.dispose(); } });
test('发单前持久化去重，重复 requestId 不重复调用供应商', async () => { const f = await fixture(); try { await consent(f.service, 'portrait', 'portrait-1'); await consent(f.service, 'voice', 'voice-1'); const a = await f.service.execute('user-a', { op: 'shot.audio', dataUrl: audio, requestId: 'audio-1', costConfirmed: true }); const frame = await f.service.execute('user-a', { op: 'shot.frame', imageDataUrls: [image], prompt: '人物确认图', requestId: 'frame-1', costConfirmed: true }); const input = { op: 'shot.submit', audioAssetId: (a as any).data.assetId, frameAssetId: (frame as any).data.assetId, requestId: 'submit-1', costConfirmed: true }; const one = await f.service.execute('user-a', input); const two = await f.service.execute('user-a', input); assert.deepEqual(two, one); assert.equal(f.wan.submitCalls, 1); } finally { await f.dispose(); } });
test('损坏状态文件拒绝启动', async () => { const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-cloud-corrupt-')); try { await fs.writeFile(path.join(directory, 'reference-cloud.json'), '{bad'); assert.throws(() => new ReferenceCloudService({ dataDirectory: directory }), /REFERENCE_STATE_CORRUPT/); } finally { await fs.rm(directory, { recursive: true, force: true }); } });


test('官方 CosyVoice HTTP fixture 使用 input.audio 和 SpeechSynthesizer 字段', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = new DashScopeReferenceProvider('cosyvoice', 'https://workspace.cn-beijing.maas.aliyuncs.com/', 'fixture-key', 'cosyvoice-v3.5-plus', async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/customization') && JSON.parse(String(init?.body)).input.action === 'create_voice') return Response.json({ output: { voice_id: 'voice-fixture' } });
    if (String(url).endsWith('/customization')) return Response.json({ output: { status: 'OK' } });
    return Response.json({ output: { audio: { url: 'https://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/fixture.wav?sig=x' } } });
  });
  const enrolled = await provider.enrollVoice({ model: 'cosyvoice-v3.5-plus', audioUrl: 'https://media.example/voice-token', prefix: 'u1234' });
  const preview = await provider.previewVoice({ model: 'cosyvoice-v3.5-plus', providerId: enrolled.providerId, text: '你好' });
  assert.equal(enrolled.providerId, 'voice-fixture'); assert.match(preview.assetUrl, /^https:\/\//);
  assert.equal(calls[0].url, 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization');
  assert.equal(calls[1].url, 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/customization');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { model: 'voice-enrollment', input: { action: 'create_voice', target_model: 'cosyvoice-v3.5-plus', audio: 'https://media.example/voice-token', prefix: 'u1234' } });
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), { model: 'cosyvoice-v3.5-plus', input: { text: '你好', voice: 'voice-fixture', format: 'wav', sample_rate: 24000 } });
});

test('官方 Wan S2V fixture 使用异步首镜字段和 results.video_url 轮询字段', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = new DashScopeReferenceProvider('wan', 'https://workspace.cn-beijing.maas.aliyuncs.com/', 'fixture-key', 'wan2.2-s2v', async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/video-synthesis')) return Response.json({ output: { task_id: 'task-fixture' } });
    return Response.json({ output: { task_status: 'SUCCEEDED', results: { video_url: 'http://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/video.mp4?sig=x' } } });
  });
  const submitted = await provider.submitShot({ imageUrl: 'https://media.example/frame-token', audioUrl: 'https://media.example/audio-token', resolution: '480P' });
  const polled = await provider.pollShot(submitted.taskId);
  assert.deepEqual(submitted, { taskId: 'task-fixture' }); assert.equal(polled.status, 'succeeded'); assert.match(polled.assetUrl || '', /^http:\/\//);
  assert.equal(calls[0].url, 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/image2video/video-synthesis');
  assert.equal(new Headers(calls[0].init?.headers).get('X-DashScope-Async'), 'enable');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { model: 'wan2.2-s2v', input: { image_url: 'https://media.example/frame-token', audio_url: 'https://media.example/audio-token' }, parameters: { resolution: '480P' } });
  assert.equal(calls[1].url, 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/tasks/task-fixture');
});

test('临时托管未就绪时在发起计费调用前失败关闭', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-cloud-no-host-'));
  const provider = new MockProvider('cosyvoice');
  try {
    const service = new ReferenceCloudService({ dataDirectory: directory, providers: [provider] });
    await consent(service, 'voice', 'consent-no-host');
    const result = await service.execute('user-a', { op: 'voice.enroll', audio, requestId: 'enroll-no-host', costConfirmed: true });
    assert.equal(result.success, false);
    if (!result.success) assert.equal(result.error.code, 'MEDIA_HOST_NOT_CONFIGURED');
    assert.equal(provider.enrollCalls, 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

