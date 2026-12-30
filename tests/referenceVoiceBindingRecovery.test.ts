// 隔离假数据与 fetch 桩：不读取真实密钥，不查询或改绑真实音色。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReferenceCloudService, type ReferenceResult } from '../electron/services/referenceModelRuntime';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRouting, ResolvedReferenceModel } from '../electron/services/referenceProviderTypes';
import { createReferenceDesktopBridge } from '../electron/services/referenceDesktopBridge';
import { ReferenceVoicePanel } from '../src/components/reference/ReferenceVoicePanel';

const owner = 'binding-recovery-owner';
const voiceId = 'voice-existing';
const previousProfileId = 'a'.repeat(64);
const model = 'cosyvoice-v3.5-plus';
const endpoint = 'https://fixture-workspace.cn-beijing.maas.aliyuncs.com';
function success(result: ReferenceResult): Record<string, any> {
  assert.equal(result.success, true, !result.success ? result.error.message : '');
  if (!result.success) throw Error(result.error.code);
  return result.data;
}
function failure(result: ReferenceResult, code: string) {
  assert.equal(result.success, false);
  if (!result.success) assert.equal(result.error.code, code);
}
async function fixture(t: TestContext, patch: Partial<ResolvedReferenceModel> = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-binding-recovery-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  const profile: ResolvedReferenceModel = { role: 'voice', protocol: 'dashscope-cosyvoice', endpoint, model, apiKey: 'fixture-new-key-not-real', ...patch };
  const candidateProfileId = referenceProfileId(profile);
  const routing: ReferenceRouting = { active: { voice: candidateProfileId, frame: '', video: '' }, profiles: { [candidateProfileId]: profile } };
  const store = { version: 1, consents: { [owner]: { voice: { granted: true } } }, assets: {}, voices: { [voiceId]: { id: voiceId, ownerId: owner, providerId: 'fixture-provider-voice-secret', model, profileId: previousProfileId, status: 'ready' } }, shots: {}, idempotency: { historical: { ownerId: owner, op: 'voice.preview', fingerprint: 'original', status: 'pending' } } };
  const file = path.join(directory, 'reference-cloud.json');
  await fs.writeFile(file, JSON.stringify(store), 'utf8');
  const state = { status: 'OK' as unknown, targetModel: model as unknown, httpStatus: 200, networkFailure: false, beforeReply: undefined as (() => Promise<void>) | undefined, calls: [] as Array<{ action: string; url: string; method: string }> };
  const options = { dataDirectory: directory, providers: [], providerFetch: (async (url: any, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    state.calls.push({ action: body.input.action, url: String(url), method: init?.method || '' });
    assert.equal(body.input.action, 'query_voice', '恢复操作不得创建、合成或删除音色');
    assert.equal(body.input.voice_id, 'fixture-provider-voice-secret');
    assert.equal(body.model, 'voice-enrollment');
    await state.beforeReply?.();
    if (state.networkFailure) throw Error('fixture timeout');
    return Response.json({ output: { status: state.status, target_model: state.targetModel }, secret: 'must-not-escape' }, { status: state.httpStatus });
  }) as typeof fetch };
  let service = new ReferenceCloudService(options);
  const recover = (extra: Record<string, unknown> = {}, actor = owner) => service.execute(actor, { op: 'voice.recover', voiceId, confirmed: true, previousProfileId, candidateProfileId, ...extra }, routing);
  return { directory, file, store, profile, routing, state, candidateProfileId, recover, get service() { return service; }, restart() { service = new ReferenceCloudService(options); }, read: async () => JSON.parse(await fs.readFile(file, 'utf8')) };
}

test('检查绑定仅返回脱敏候选，不发请求、不改变历史记录', async t => {
  const f = await fixture(t); const before = await fs.readFile(f.file, 'utf8');
  const binding = success(await f.service.execute(owner, { op: 'voice.binding', voiceId }, f.routing));
  assert.equal(binding.missing, true); assert.equal(binding.canRecover, true);
  assert.deepEqual(binding.candidate, { profileId: f.candidateProfileId, endpoint, model });
  const raw = JSON.stringify(binding); assert.equal(raw.includes(f.profile.apiKey), false); assert.equal(raw.includes('fixture-provider-voice-secret'), false);
  assert.equal(f.state.calls.length, 0); assert.equal(await fs.readFile(f.file, 'utf8'), before);
});

test('没有显式确认不能查询或改绑', async t => {
  const f = await fixture(t); failure(await f.recover({ confirmed: false }), 'VOICE_BINDING_CONFIRMATION_REQUIRED');
  assert.equal(f.state.calls.length, 0); assert.equal((await f.read()).voices[voiceId].profileId, previousProfileId);
});

for (const extra of [{ previousProfileId: 'stale' }, { candidateProfileId: 'stale' }]) test('确认后原绑定或候选变更必须重新检查：' + Object.keys(extra)[0], async t => {
  const f = await fixture(t); failure(await f.recover(extra), 'VOICE_BINDING_CHANGED'); assert.equal(f.state.calls.length, 0);
});

for (const patch of [{ model: 'cosyvoice-v3.5-flash' }, { protocol: 'reference-v1' as const }, { endpoint: 'https://unverified.example.test' }, { endpoint: endpoint + '.attacker.example.test' }, { endpoint: endpoint + ':8443' }, { endpoint: endpoint + '/unverified' }]) test('不向模型不匹配或未经验证的接口发送旧音色：' + JSON.stringify(patch), async t => {
  const f = await fixture(t, patch); const binding = success(await f.service.execute(owner, { op: 'voice.binding', voiceId }, f.routing));
  assert.equal(binding.canRecover, false); failure(await f.recover(), 'VOICE_BINDING_RECOVERY_UNAVAILABLE'); assert.equal(f.state.calls.length, 0);
});

for (const status of ['OK', 'DEPLOYING', 'UNDEPLOYED']) test('仅查询旧音色并核验目标模型后恢复，真实保存状态：' + status, async t => {
  const f = await fixture(t); f.state.status = status;
  const data = success(await f.recover()); assert.equal(data.voiceId, voiceId); assert.equal(data.status, status === 'OK' ? 'ready' : status === 'DEPLOYING' ? 'pending' : 'failed');
  const saved = await f.read(); assert.equal(saved.voices[voiceId].profileId, f.candidateProfileId); assert.equal(saved.voices[voiceId].providerId, f.store.voices[voiceId].providerId);
  assert.deepEqual(saved.idempotency, f.store.idempotency); assert.equal(f.state.calls.length, 1);
  assert.deepEqual(f.state.calls[0], { action: 'query_voice', method: 'POST', url: endpoint + '/api/v1/services/audio/tts/customization' });
  f.restart(); assert.equal(success(await f.service.execute(owner, { op: 'voice.binding', voiceId }, f.routing)).missing, false);
  failure(await f.recover(), 'VOICE_BINDING_PRESENT'); assert.equal(f.state.calls.length, 1);
});

for (const targetModel of [undefined, 'different-model']) test('供应商目标模型缺失或不匹配不能改绑：' + targetModel, async t => {
  const f = await fixture(t); f.state.targetModel = targetModel;
  failure(await f.recover(), targetModel ? 'VOICE_TARGET_MODEL_MISMATCH' : 'VOICE_BINDING_QUERY_FAILED');
  assert.equal((await f.read()).voices[voiceId].profileId, previousProfileId);
});

for (const mode of ['http', 'network', 'unknown-status']) test('查询失败保留原绑定及历史 pending，不误报收费提交：' + mode, async t => {
  const f = await fixture(t); if (mode === 'http') f.state.httpStatus = 401; if (mode === 'network') f.state.networkFailure = true; if (mode === 'unknown-status') f.state.status = 'UNKNOWN';
  const before = await fs.readFile(f.file, 'utf8'); const result = await f.recover(); failure(result, 'VOICE_BINDING_QUERY_FAILED');
  assert.equal(JSON.stringify(result).includes('must-not-escape'), false); assert.equal(await fs.readFile(f.file, 'utf8'), before); assert.equal(f.state.calls.length, 1);
});

test('账号隔离与撤回同意均禁止检查和恢复', async t => {
  const f = await fixture(t); failure(await f.recover({}, 'other-owner'), 'ASSET_NOT_FOUND');
  success(await f.service.execute(owner, { op: 'consent.set', scope: 'voice', granted: false, noticeVersion: 'fixture', purpose: 'offline recovery test', requestId: 'revoke' }, f.routing));
  assert.equal((await f.recover()).success, false); assert.equal(f.state.calls.length, 0);
});

test('查询期间撤回后重新同意不能复活已撤回音色', async t => {
  const f = await fixture(t); f.state.beforeReply = async () => {
    success(await f.service.execute(owner, { op: 'consent.set', scope: 'voice', granted: false, noticeVersion: 'fixture', purpose: 'offline recovery test', requestId: 'revoke-inflight' }, f.routing));
    success(await f.service.execute(owner, { op: 'consent.set', scope: 'voice', granted: true, noticeVersion: 'fixture', purpose: 'offline recovery test', requestId: 'regrant-inflight' }, f.routing));
  };
  failure(await f.recover(), 'ASSET_NOT_FOUND'); const saved = await f.read(); assert.equal(saved.voices[voiceId].profileId, previousProfileId); assert.equal(saved.voices[voiceId].status, 'deleting');
});

test('原绑定可用时禁止覆盖，不回退到当前新配置', async t => {
  const f = await fixture(t); const old = { ...f.profile, apiKey: 'fixture-original-key' }; const oldId = referenceProfileId(old);
  f.routing.profiles[oldId] = old; const s = await f.read(); s.voices[voiceId].profileId = oldId; await fs.writeFile(f.file, JSON.stringify(s), 'utf8'); f.restart();
  failure(await f.recover({ previousProfileId: oldId }), 'VOICE_BINDING_PRESENT'); assert.equal(f.state.calls.length, 0);
});

test('桌面入口使用当前音色，核验成功后刷新状态且重启保留，不动收费记录', async t => {
  const f = await fixture(t); const bridgeRoot = path.join(f.directory, 'desktop'); const ownerDir = path.join(bridgeRoot, createHash('sha256').update(owner).digest('hex').slice(0, 32));
  await fs.mkdir(ownerDir, { recursive: true }); const desktopFile = path.join(ownerDir, 'reference-video.json');
  const desktop = { consent: { likeness: true, voice: true }, assets: [], projects: [], paidRequests: { untouched: true }, voiceId, voiceStatus: 'pending' };
  await fs.writeFile(desktopFile, JSON.stringify(desktop), 'utf8');
  const deps = { root: bridgeRoot, listHistory: async () => [], getHistory: async () => undefined, exportVideo: async () => '', cloud: async (actor: string, input: Record<string, unknown>) => { const result = await f.service.execute(actor, input, f.routing); if (!result.success) throw Object.assign(Error(result.error.message), { code: result.error.code }); return result.data; } };
  const bridge = createReferenceDesktopBridge(deps); const checked = await bridge.run(owner, { op: 'voice.binding' } as any); assert.equal(checked.success, true);
  const stale = await bridge.run(owner, { op: 'voice.recover', voiceId: 'another-voice', confirmed: true, previousProfileId, candidateProfileId: f.candidateProfileId } as any); assert.equal(stale.success, false); assert.equal(f.state.calls.length, 0);
  const recovered = await bridge.run(owner, { op: 'voice.recover', voiceId, confirmed: true, previousProfileId, candidateProfileId: f.candidateProfileId } as any); assert.equal(recovered.success, true, recovered.error);
  assert.deepEqual((recovered.data as any).voice, { voiceId, status: 'ready' });
  const saved = JSON.parse(await fs.readFile(desktopFile, 'utf8')); assert.deepEqual(saved.paidRequests, desktop.paidRequests); assert.equal(saved.voiceStatus, 'ready');
  const restarted = createReferenceDesktopBridge(deps); assert.equal((await restarted.run(owner, { op: 'voice.binding' } as any)).success, true);
});

test('已就绪的旧音色也显示恢复入口，忙碌时禁用', () => {
  const props = { busy: false, recording: false, recordingMs: 0, enrolled: true, canUseVoice: false, voice: { voiceId, status: 'ready' as const }, onRecord() {}, onEnroll() {}, onPreview() {}, onRecoverVoice() {} };
  const html = renderToStaticMarkup(React.createElement(ReferenceVoicePanel, props)); assert.ok(html.includes('检查/恢复音色绑定'));
  const busy = renderToStaticMarkup(React.createElement(ReferenceVoicePanel, { ...props, busy: true })); assert.match(busy, new RegExp('disabled=""[^>]*>检查/恢复音色绑定'));
});
