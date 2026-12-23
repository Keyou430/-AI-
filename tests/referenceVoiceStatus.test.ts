import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';
import { DashScopeReferenceProvider, ReferenceCloudService } from '../electron/services/referenceModelRuntime';
import { createReferenceDesktopBridge } from '../electron/services/referenceDesktopBridge';
import { createReferenceProvider } from '../electron/services/referenceProviderAdapter';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import { RuntimeLogger } from '../electron/services/runtimeLogger';
import { ReferenceVoicePanel } from '../src/components/reference/ReferenceVoicePanel';

async function fixture(t: TestContext, native = false) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-voice-status-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  const state = { status: 'DEPLOYING' as string | undefined, httpFailure: false, requests: [] as Array<{ origin: string; op: string }> };
  const routing: any = { active: { voice: '', frame: '', video: '' }, profiles: {} };
  for (const role of ['voice', 'frame', 'video']) {
    const profile = { role, protocol: native && role === 'voice' ? 'dashscope-cosyvoice' : 'reference-v1', endpoint: 'https://chosen.example', model: 'fixture-' + role, apiKey: 'fixture-status-private-key' };
    const id = referenceProfileId(profile as any); routing.active[role] = id; routing.profiles[id] = profile;
  }
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/audio.wav') return new Response(Buffer.from('RIFF-fixture-wave'), { headers: { 'Content-Type': 'audio/wav' } });
    const body = JSON.parse(String(init?.body)); const op = body.input?.action || body.op;
    state.requests.push({ origin: url.origin, op });
    if ((op === 'query_voice' || op === 'voice.status') && state.httpFailure) return Response.json({ secret: 'fixture-status-private-key' }, { status: 429 });
    if (op === 'create_voice') return Response.json({ output: { voice_id: 'provider-voice' } });
    if (op === 'query_voice') return Response.json({ output: { status: state.status } });
    const data = op === 'voice.enroll' ? { voiceId: 'provider-voice', status: state.status } : op === 'voice.status' ? { status: state.status } : op === 'voice.preview' ? { assetUrl: url.origin + '/audio.wav' } : {};
    return Response.json({ success: true, data });
  }) as typeof fetch;
  const logDir = path.join(directory, 'logs'); const logger = new RuntimeLogger(logDir);
  const runtimeOptions = { dataDirectory: path.join(directory, 'runtime'), ownerId: 'owner', fetch: fetchImpl, logger };
  let runtime = createLocalReferenceRuntime(runtimeOptions);
  const bridgeOptions = { root: path.join(directory, 'projects'), listHistory: async () => [], getHistory: async () => undefined, exportVideo: async () => '', logger, cloud: async (_owner: string, request: any) => runtime.call({ ...request, referenceRouting: routing }) };
  let bridge = createReferenceDesktopBridge(bridgeOptions);
  const response = (request: any) => bridge.run('owner', request);
  const invoke = async (request: any): Promise<any> => { const result = await response(request); assert.equal(result.success, true, result.error); return result.data; };
  await invoke({ op: 'consent', kind: 'likeness', granted: true }); await invoke({ op: 'consent', kind: 'voice', granted: true });
  const recording = (await invoke({ op: 'assets.record', data: Buffer.from('RIFF-fixture-wave').toString('base64'), mimeType: 'audio/wav' })).asset;
  const enroll = () => invoke({ op: 'voice.enroll', assetId: recording.id, requestId: 'one-enrollment', costConfirmed: true });
  return { state, invoke, response, enroll, routing, directory, logDir, get runtime() { return runtime; }, restart: () => { runtime = createLocalReferenceRuntime(runtimeOptions); bridge = createReferenceDesktopBridge(bridgeOptions); } };
}

test('部署中登记不得伪装就绪，也不得调用收费试听', async t => {
  const f = await fixture(t); assert.equal((await f.enroll()).voice.status, 'pending');
  assert.equal((await f.invoke({ op: 'state' })).voice.status, 'pending');
  const result = await f.response({ op: 'voice.preview', text: '试听', requestId: 'preview-not-ready', costConfirmed: true });
  assert.equal(result.success, false); assert.equal(result.errorCode, 'VOICE_NOT_READY');
  assert.equal(f.state.requests.filter(r => r.op === 'voice.preview').length, 0);
});
for (const native of [false, true]) test('查询部署中音色转为就绪，不重复登记：' + (native ? '百炼原生' : '自选网关'), async t => {
  const f = await fixture(t, native); await f.enroll();
  assert.equal((await f.invoke({ op: 'voice.status' })).voice.status, 'pending');
  f.state.status = 'OK'; const ready = await f.invoke({ op: 'voice.status' }); assert.equal(ready.voice.status, 'ready');
  assert.equal((await f.invoke({ op: 'state' })).voice.status, 'ready');
  assert.equal(f.state.requests.filter(r => ['voice.enroll', 'create_voice'].includes(r.op)).length, 1);
  if (!native) assert.ok((await f.invoke({ op: 'voice.preview', text: '换句试听', requestId: 'ready-preview', costConfirmed: true })).asset.previewUrl);
});

test('部署失败状态如实保存，未知状态与查询失败不得放行', async t => {
  const f = await fixture(t); await f.enroll(); f.state.status = 'UNDEPLOYED';
  assert.equal((await f.invoke({ op: 'voice.status' })).voice.status, 'failed');
  f.state.status = 'unrecognized'; assert.equal((await f.response({ op: 'voice.status' })).success, false);
  assert.equal((await f.invoke({ op: 'state' })).voice.status, 'failed');
  f.state.httpFailure = true; assert.equal((await f.response({ op: 'voice.status' })).success, false);
  const raw = (await Promise.all((await fs.readdir(f.logDir)).map(name => fs.readFile(path.join(f.logDir, name), 'utf8')))).join('');
  assert.ok(raw.includes('voice.status')); assert.equal(raw.includes('fixture-status-private-key'), false);
});

test('查询继续绑定登记时供应商，不向新选供应商发送旧音色', async t => {
  const f = await fixture(t); await f.enroll();
  const profile = { ...f.routing.profiles[f.routing.active.voice], endpoint: 'https://different.example', model: 'other-model' };
  const id = referenceProfileId(profile); f.routing.profiles[id] = profile; f.routing.active.voice = id; f.state.status = 'OK';
  assert.equal((await f.invoke({ op: 'voice.status' })).voice.status, 'ready');
  assert.ok(f.state.requests.filter(r => r.op === 'voice.status').every(r => r.origin === 'https://chosen.example'));
});

test('旧版已登记状态通过查询恢复，重启后仍保留真实就绪状态', async t => {
  const f = await fixture(t); const voiceId = (await f.enroll()).voice.voiceId;
  const ownerFolders = await fs.readdir(path.join(f.directory, 'projects'));
  const stateFile = path.join(f.directory, 'projects', ownerFolders[0], 'reference-video.json');
  const stored = JSON.parse(await fs.readFile(stateFile, 'utf8')); delete stored.voiceStatus; await fs.writeFile(stateFile, JSON.stringify(stored));
  f.restart(); assert.equal((await f.invoke({ op: 'state' })).voice.status, 'pending'); f.state.status = 'OK';
  assert.equal((await f.invoke({ op: 'voice.status' })).voice.voiceId, voiceId); f.restart();
  assert.equal((await f.invoke({ op: 'state' })).voice.status, 'ready');
  assert.equal(f.state.requests.filter(r => r.op === 'voice.enroll').length, 1);
});

test('查询拒绝其他账号和已撤回的音色，不绕过用途同意', async t => {
  const f = await fixture(t); const voiceId = (await f.enroll()).voice.voiceId;
  const other = createLocalReferenceRuntime({ dataDirectory: path.join(f.directory, 'runtime'), ownerId: 'other-owner' });
  await assert.rejects(other.call({ op: 'voice.status', voiceId, referenceRouting: f.routing }), { code: 'ASSET_NOT_FOUND' });
  await f.invoke({ op: 'consent', kind: 'voice', granted: false }); const calls = f.state.requests.length;
  assert.equal((await f.response({ op: 'voice.status' })).success, false); assert.equal(f.state.requests.length, calls);
});

test('原生状态查询复用 query_voice 而非 create_voice', async () => {
  const bodies: any[] = []; const provider = createReferenceProvider({ role: 'voice', protocol: 'dashscope-cosyvoice', endpoint: 'https://selected.example', model: 'custom-voice', apiKey: 'fixture-key' }, (async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ output: { status: 'OK' } }); }) as typeof fetch);
  assert.equal(await (provider as any).queryVoice('provider-id'), 'OK');
  assert.deepEqual(bodies, [{ model: 'voice-enrollment', input: { action: 'query_voice', voice_id: 'provider-id' } }]);
});

test('界面部署中显示查询入口并关闭试听，不能显示假就绪', () => {
  const html = renderToStaticMarkup(React.createElement(ReferenceVoicePanel, { busy: false, recording: false, recordingMs: 0, enrolled: true, canUseVoice: true, voice: { voiceId: 'id', status: 'pending' }, onRecord() {}, onEnroll() {}, onPreview() {}, onRefreshVoice() {} } as any));
  assert.ok(html.includes('刷新音色状态')); assert.ok(html.includes('部署中')); assert.equal(html.includes('voice-audition-text'), false);
});

test('自选网关没有返回登记状态时保持部署中，不默认为就绪', async t => {
  const f = await fixture(t); f.state.status = undefined; assert.equal((await f.enroll()).voice.status, 'pending');
  assert.equal((await f.response({ op: 'voice.status' })).success, false);
  assert.equal((await f.invoke({ op: 'state' })).voice.status, 'pending');
});
test('待就绪音色不能通过逐镜口播绕过试听门禁', async t => {
  const f = await fixture(t); const voiceId = (await f.enroll()).voice.voiceId;
  await assert.rejects(f.runtime.call({ op: 'shot.audio', voiceId, text: '尚未就绪的台词', requestId: 'blocked-audio', costConfirmed: true, referenceRouting: f.routing }), { code: 'VOICE_NOT_READY' });
  assert.equal(f.state.requests.filter(r => r.op === 'voice.preview').length, 0);
});
test('音色就绪后界面开放换句试听，不再显示部署中', () => {
  const html = renderToStaticMarkup(React.createElement(ReferenceVoicePanel, { busy: false, recording: false, recordingMs: 0, enrolled: true, canUseVoice: true, voice: { voiceId: 'id', status: 'ready' }, onRecord() {}, onEnroll() {}, onPreview() {}, onRefreshVoice() {} } as any));
  assert.ok(html.includes('voice-audition-text')); assert.equal(html.includes('音色部署中'), false);
});

test('历史原生适配器同样提供只读音色详情查询', async () => {
  const calls: any[] = []; const provider = new DashScopeReferenceProvider('cosyvoice', 'https://fixture.cn-beijing.maas.aliyuncs.com', 'fixture-key', 'cosyvoice-fixture', (async (_input, init) => { calls.push(JSON.parse(String(init?.body))); return Response.json({ output: { status: 'DEPLOYING' } }); }) as typeof fetch);
  assert.equal(await provider.queryVoice('old-provider-id'), 'DEPLOYING');
  assert.deepEqual(calls[0].input, { action: 'query_voice', voice_id: 'old-provider-id' });
});
test('没有状态查询能力的旧适配器明确拒绝，不重复登记', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-voice-status-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  let enrollments = 0;
  const provider: any = { name: 'cosyvoice', configured: true, enrollVoice: async () => { enrollments++; return { providerId: 'legacy-voice', status: 'DEPLOYING' }; }, deleteVoice: async () => {} };
  const service = new ReferenceCloudService({ dataDirectory: directory, providers: [provider], mediaHost: { configured: true, put: () => 'https://fixture.example/sample.wav', revoke() {} } });
  await service.execute('owner', { op: 'consent.set', scope: 'voice', granted: true, requestId: 'consent', noticeVersion: 'test', purpose: '本人音色测试' });
  const enrolled: any = await service.execute('owner', { op: 'voice.enroll', audio: 'data:audio/wav;base64,' + Buffer.from('RIFF-fixture').toString('base64'), requestId: 'one-enrollment', costConfirmed: true });
  assert.equal(enrolled.success, true); const result: any = await service.execute('owner', { op: 'voice.status', voiceId: enrolled.data.voiceId });
  assert.equal(result.success, false); assert.equal(result.error.code, 'VOICE_STATUS_UNSUPPORTED'); assert.equal(enrollments, 1);
});
