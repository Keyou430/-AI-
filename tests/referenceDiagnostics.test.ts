import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';
import { createReferenceDesktopBridge, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRole, ReferenceRouting } from '../electron/services/referenceProviderTypes';
import { RuntimeLogger } from '../electron/services/runtimeLogger';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const wav = Buffer.from('RIFF-mocked-wave-only').toString('base64');
const video = Buffer.from('mocked-video-data-not-a-real-mp4');
const privateText = '仅用于模拟验收的私密口播，不应进入运行日志。';
const secret = 'fixture-private-key-never-log';
const operationId = '7ad31ada-9c52-4ef8-81eb-5c9006b212e6';

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-flow-diagnostics-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  const logDirectory = path.join(directory, 'logs');
  const logger = new RuntimeLogger(logDirectory);
  const routing: ReferenceRouting = { active: { voice: '', frame: '', video: '' }, profiles: {} };
  for (const role of ['voice', 'frame', 'video'] as ReferenceRole[]) {
    const profile = { role, protocol: 'reference-v1' as const, endpoint: 'https://selected.example', model: 'fixture-' + role, apiKey: secret };
    const id = referenceProfileId(profile); routing.active[role] = id; routing.profiles[id] = profile;
  }
  const state = { httpFailure: 0, taskFailure: false, mime: 'video/mp4', requests: 0 };
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    state.requests++;
    const url = new URL(String(input));
    if (url.pathname.endsWith('/audio.wav')) return new Response(Buffer.from(wav, 'base64'), { headers: { 'Content-Type': 'audio/wav' } });
    if (url.pathname.endsWith('/frame.png')) return new Response(Buffer.from(png, 'base64'), { headers: { 'Content-Type': 'image/png' } });
    if (url.pathname.endsWith('/video')) return new Response(video, { headers: { 'Content-Type': state.mime } });
    assert.equal(url.origin, 'https://selected.example'); assert.equal(url.pathname, '/reference-video');
    const body = JSON.parse(String(init?.body));
    if (body.op === 'voice.enroll' && state.httpFailure) return Response.json({ privateBody: privateText, apiKey: secret }, { status: state.httpFailure });
    const data = body.op === 'voice.enroll' ? { voiceId: 'fixture-voice', status: 'OK' }
      : body.op === 'voice.preview' ? { assetUrl: url.origin + '/audio.wav' }
      : body.op === 'shot.frame' ? { assetUrl: url.origin + '/frame.png' }
      : body.op === 'shot.submit' ? { taskId: 'fixture-task' }
      : body.op === 'shot.poll' ? { status: state.taskFailure ? 'failed' : 'succeeded', assetUrl: url.origin + '/video' }
      : {};
    return Response.json({ success: true, data });
  }) as typeof fetch;
  const logOptions = { logger, operationId };
  const runtime = createLocalReferenceRuntime({ dataDirectory: path.join(directory, 'runtime'), ownerId: 'fixture-owner', forbiddenOrigins: ['https://auth.example'], fetch: fetchImpl, ...logOptions });
  const bridgeOptions = { root: path.join(directory, 'projects'), listHistory: async () => [], getHistory: async () => undefined,
    cloud: async (_owner: string, request: Record<string, unknown>) => runtime.call({ ...request, referenceRouting: routing }),
    exportVideo: async (_shots: unknown, outputPath: string) => { await fs.writeFile(outputPath, video); return { outputPath }; },
    ...logOptions };
  let bridge = createReferenceDesktopBridge(bridgeOptions);
  const invoke = async (request: ReferenceVideoRequest) => {
    const response = await bridge.run('fixture-owner', request); assert.equal(response.success, true, response.error); return response.data as any;
  };
  const prepare = async () => {
    await invoke({ op: 'consent', kind: 'likeness', granted: true });
    await invoke({ op: 'consent', kind: 'voice', granted: true });
    await invoke({ op: 'assets.import', files: [
      { name: 'portrait.png', type: 'image/png', data: png, role: 'portrait', isPrimary: true },
      { name: 'background.png', type: 'image/png', data: png, role: 'background' },
    ] });
    return (await invoke({ op: 'assets.record', data: wav, mimeType: 'audio/wav' })).asset;
  };
  const submit = async () => {
    const recording = await prepare();
    await invoke({ op: 'voice.enroll', assetId: recording.id, requestId: 'voice-1', costConfirmed: true });
    const project = (await invoke({ op: 'project.create', source: 'text', content: privateText })).project;
    const ids = { projectId: project.id, shotId: project.shots[0].id };
    await invoke({ op: 'shot.audio', ...ids, requestId: 'audio-1', costConfirmed: true });
    await invoke({ op: 'shot.frame', ...ids, requestId: 'frame-1', costConfirmed: true });
    await invoke({ op: 'shot.confirm', ...ids, audioConfirmed: true, frameConfirmed: true });
    await invoke({ op: 'shot.submit', ...ids, requestId: 'submit-1', costConfirmed: true });
    return ids;
  };
  const logs = async () => {
    const files = await fs.readdir(logDirectory).catch(() => []);
    return (await Promise.all(files.map(file => fs.readFile(path.join(logDirectory, file), 'utf8')))).join('').trim().split(String.fromCharCode(10)).filter(Boolean).map(line => JSON.parse(line));
  };
  return { state, bridge, invoke, prepare, submit, logs, directory, restart: () => { bridge = createReferenceDesktopBridge(bridgeOptions); } };
}

for (const mime of ['video/mp4', 'video/webm']) test('真实桥接与本地运行器串联后可预览、恢复并导出：' + mime, async t => {
  const f = await fixture(t); f.state.mime = mime; const ids = await f.submit();
  const completed = await f.invoke({ op: 'shot.poll', ...ids });
  assert.equal(completed.shot.status, 'ready');
  assert.ok(completed.shot.videoPreviewUrl.startsWith('data:' + mime + ';base64,'));
  f.restart(); assert.equal((await f.invoke({ op: 'state' })).project.shots[0].status, 'ready');
  await f.invoke({ op: 'shot.adopt', ...ids }); const calls = f.state.requests;
  const preview = await f.invoke({ op: 'project.preview', projectId: ids.projectId }); assert.ok(preview.previewUrl.startsWith('data:video/mp4;base64,'));
  const exported = await f.invoke({ op: 'project.export', projectId: ids.projectId, format: 'mp4' });
  assert.deepEqual(await fs.readFile(exported.download), video); assert.equal(f.state.requests, calls, '预览和导出不得重新调用付费模型');
});

test('供应商 HTTP 失败留下关联编号、环节及状态，不记录素材、台词或密钥', async t => {
  const f = await fixture(t); const recording = await f.prepare(); f.state.httpFailure = 429;
  const response = await f.bridge.run('fixture-owner', { op: 'voice.enroll', assetId: recording.id, requestId: 'failed-voice', costConfirmed: true });
  assert.equal(response.success, false); const entries = await f.logs();
  assert.ok(entries.some(entry => entry.event === 'reference.network.failed' && entry.error?.status === 429));
  assert.ok(entries.some(entry => entry.event === 'reference.model.failed' && entry.kind === 'voice.enroll'));
  assert.ok(entries.some(entry => entry.event === 'reference.operation.failed' && entry.kind === 'voice.enroll'));
  assert.ok(entries.every(entry => entry.operationId === operationId));
  for (const forbidden of [secret, privateText, png, wav, 'Authorization', 'data:']) assert.equal(JSON.stringify(entries).includes(forbidden), false, forbidden);
});

test('上游 HTTP 200 但任务 FAILED 仍记录失败而不是生成成功', async t => {
  const f = await fixture(t); const ids = await f.submit(); f.state.taskFailure = true;
  const result = await f.invoke({ op: 'shot.poll', ...ids }); assert.equal(result.shot.status, 'failed');
  assert.ok((await f.logs()).some(entry => entry.event === 'reference.task.failed' && entry.errorCode === 'PROVIDER_TASK_FAILED'));
});
