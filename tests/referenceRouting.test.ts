import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ReferenceCloudService } from '../server/referenceCloud';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRouting } from '../electron/services/referenceProviderTypes';
import { createReferenceProvider, isAllowedReferenceEndpoint } from '../server/referenceProviderAdapter';

const routing = (protocol: ReferenceRouting['profiles'][string]['protocol'], endpoint: string): ReferenceRouting => ({
  active: { voice: 'voice-profile', frame: 'frame-profile', video: 'video-profile' },
  profiles: {
    'voice-profile': { role: 'voice', protocol: 'reference-v1', endpoint: 'https://gateway.example.test/api', model: 'voice-model', apiKey: 'voice-secret' },
    'frame-profile': { role: 'frame', protocol: 'dashscope-image', endpoint: 'https://workspace.ap-southeast-1.maas.aliyuncs.com/api/v1', model: 'qwen-image-2.0-pro', apiKey: 'frame-secret' },
    'video-profile': { role: 'video', protocol, endpoint, model: 'happywan-model', apiKey: 'video-secret' },
  },
});

test('rejects HTTP, loopback, private and malformed reference endpoints', () => {
  assert.equal(isAllowedReferenceEndpoint('http://gateway.example.test'), false);
  assert.equal(isAllowedReferenceEndpoint('https://localhost:8443/api'), false);
  assert.equal(isAllowedReferenceEndpoint('https://127.0.0.1/api'), false);
  assert.equal(isAllowedReferenceEndpoint('https://10.0.0.2/api'), false);
  assert.equal(isAllowedReferenceEndpoint('https://gateway.example.test/api?token=secret'), false);
  assert.equal(isAllowedReferenceEndpoint('https://gateway.example.test/api'), true);
});

test('reference-v1 uses the project gateway contract and never exposes the key in output', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = createReferenceProvider(routing('reference-v1', 'https://gateway.example.test/api').profiles['video-profile'], async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ success: true, data: { taskId: 'task-1', assetUrl: 'https://gateway.example.test/result.mp4' } });
  });
  const result = await provider.submitShot({ imageUrl: 'https://media.example/frame', audioUrl: 'https://media.example/audio', resolution: '720P' });
  assert.deepEqual(result, { taskId: 'task-1' });
  assert.equal(calls[0].url, 'https://gateway.example.test/api/reference-video');
  assert.equal(new Headers(calls[0].init?.headers).get('Authorization'), 'Bearer video-secret');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    op: 'shot.submit',
    model: 'happywan-model',
    input: { imageUrl: 'https://media.example/frame', audioUrl: 'https://media.example/audio', resolution: '720P' },
  });
  assert.doesNotMatch(JSON.stringify(result), /video-secret/);
});

test('HappyWan uses reference media and output.video_url, not image2video or results.video_url', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = createReferenceProvider(routing('dashscope-happywan', 'https://workspace.ap-southeast-1.maas.aliyuncs.com/api/v1').profiles['video-profile'], async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/video-synthesis')) return Response.json({ output: { task_id: 'happy-task' } });
    return Response.json({ output: { task_status: 'SUCCEEDED', video_url: 'https://dashscope-result-ap-southeast-1.oss-cn-ap-southeast-1.aliyuncs.com/video.mp4' } });
  });
  const submitted = await provider.submitShot({ imageUrl: 'https://media.example/frame', audioUrl: 'https://media.example/audio', resolution: '480P', riskConfirmed: true });
  const polled = await provider.pollShot(submitted.taskId);
  assert.deepEqual(submitted, { taskId: 'happy-task' });
  assert.equal(polled.status, 'succeeded');
  assert.match(polled.assetUrl || '', /video\.mp4$/);
  assert.equal(calls[0].url, 'https://workspace.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis');
  const body = JSON.parse(String(calls[0].init?.body));
  assert.deepEqual(body.input.media, [
    { type: 'reference_image', url: 'https://media.example/frame' },
    { type: 'reference_audio', url: 'https://media.example/audio' },
  ]);
  assert.equal(body.parameters.reference_task_type, 'reference');
  assert.equal(body.parameters.audio, true);
  assert.equal(calls[1].url, 'https://workspace.ap-southeast-1.maas.aliyuncs.com/api/v1/tasks/happy-task');
});


test('execute binds routing profiles per request and persists only the profile id', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-routing-bind-'));
  const secret = 'routing-secret-never-persisted';
  const profile = { role: 'voice' as const, protocol: 'reference-v1' as const, endpoint: 'https://gateway.example.test/api', model: 'voice-custom', apiKey: secret };
  const id = referenceProfileId(profile);
  const routing = { active: { voice: id, frame: '', video: '' }, profiles: { [id]: profile } };
  const service = new ReferenceCloudService({
    dataDirectory: directory,
    providers: [],
    mediaHost: { configured: true, put: () => 'https://media.example/reference-token', revoke() {} },
    providerFetch: async () => Response.json({ success: true, data: { voiceId: 'remote-voice', status: 'OK' } }),
  });
  try {
    await service.execute('owner', { op: 'consent.set', scope: 'voice', granted: true, noticeVersion: 'test', purpose: 'test', requestId: 'consent' });
    const result = await service.execute('owner', { op: 'voice.enroll', audio: 'data:audio/wav;base64,UklGRg==', requestId: 'enroll', costConfirmed: true }, routing);
    assert.equal(result.success, true);
    const state = await fs.readFile(path.join(directory, 'reference-cloud.json'), 'utf8');
    assert.equal(state.includes(secret), false);
    assert.equal(state.includes(id), true);
    const unconfigured = await service.execute('owner', { op: 'voice.enroll', audio: 'data:audio/wav;base64,UklGRg==', requestId: 'unconfigured', costConfirmed: true }, { active: { voice: '', frame: '', video: '' }, profiles: {} });
    assert.equal(unconfigured.success, false);
    if (!unconfigured.success) assert.equal(unconfigured.error.code, 'PROVIDER_NOT_CONFIGURED');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
