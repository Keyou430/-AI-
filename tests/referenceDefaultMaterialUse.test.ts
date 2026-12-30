import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { createReferenceDesktopBridge } from '../electron/services/referenceDesktopBridge';
import { ReferenceCloudService } from '../electron/services/referenceModelRuntime';
async function root(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-default-use-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  return directory;
}
test('桌面自用默认允许，旧撤回状态不再拦截且不伪造历史同意记录', async t => {
  const directory = await root(t);
  const ownerDirectory = path.join(directory, createHash('sha256').update('owner').digest('hex').slice(0, 32));
  await fs.mkdir(ownerDirectory);
  const file = path.join(ownerDirectory, 'reference-video.json');
  const original = JSON.stringify({ activeProjectId: null, consent: { likeness: false, voice: false, updatedAt: '2026-12-01' }, consentRevoked: { likeness: true, voice: true }, assets: [], projects: [], paidRequests: {} });
  await fs.writeFile(file, original);
  const calls: string[] = [];
  const bridge = createReferenceDesktopBridge({ root: directory, defaultMaterialUse: true, listHistory: async () => [], getHistory: async () => undefined, exportVideo: async () => '', cloud: async (_owner, request) => { calls.push(String(request.op)); return { providers: { wan: true }, mediaHost: true, singleVideoReady: true }; } });
  const state = await bridge.run('owner', { op: 'state', mode: 'single-pass' });
  assert.equal(state.success, true, state.error);
  assert.deepEqual((state.data as any).consent, { likeness: true, voice: true, updatedAt: '2026-12-01' });
  assert.equal(await fs.readFile(file, 'utf8'), original);
  const oldControl = await bridge.run('owner', { op: 'consent', kind: 'voice', granted: false });
  assert.equal(oldControl.success, true, oldControl.error);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal(calls.includes('consent.set'), false);
  const project = await bridge.run('owner', { op: 'project.create', source: 'text', content: '本人完整台词。' });
  assert.equal(project.success, true, project.error);
  const before = await fs.readFile(file, 'utf8');
  await bridge.run('owner', { op: 'consent', kind: 'likeness', granted: false });
  assert.equal(await fs.readFile(file, 'utf8'), before);
});
test('默认使用不删除运行器素材，也不改写旧授权或发起供应商请求', async t => {
  const directory = await root(t);
  const file = path.join(directory, 'reference-cloud.json');
  const original = JSON.stringify({ version: 1, consents: { owner: { portrait: { granted: false }, voice: { granted: false } } }, assets: {}, voices: {}, shots: {}, idempotency: {} });
  await fs.writeFile(file, original);
  let network = 0;
  const service = new ReferenceCloudService({ dataDirectory: directory, defaultMaterialUse: true, providers: [], providerFetch: (async () => { network++; throw Error('must not fetch'); }) as typeof fetch });
  const result = await service.execute('owner', { op: 'consent.get' });
  assert.equal(result.success, true);
  if (result.success) { assert.equal((result.data.portrait as any).granted, true); assert.equal((result.data.voice as any).granted, true); }
  const oldControl = await service.execute('owner', { op: 'consent.set', scope: 'voice', granted: false, requestId: 'obsolete-control', noticeVersion: 'old', purpose: 'old' });
  assert.equal(oldControl.success, true);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal(network, 0);
});

test('合法MP3直接成为可用录样，旧撤回请求不影响素材副本或原文件', async t => {
  const directory = await root(t);
  const original = path.join(directory, 'original.mp3');
  const bytes = Buffer.from('ID3-local-fixture');
  await fs.writeFile(original, bytes);
  const bridge = createReferenceDesktopBridge({ root: directory, defaultMaterialUse: true, listHistory: async () => [], getHistory: async () => undefined, exportVideo: async () => '', media: { choose: async () => [original], prepare: async (source, target) => { await fs.copyFile(source, target); return { type: 'audio/mpeg', size: bytes.length, durationMs: 2000, hasAudio: true }; }, extractVoice: async () => { throw Error('valid MP3 does not need extraction'); } } });
  const imported = await bridge.run('owner', { op: 'assets.media.import', kind: 'voiceSource' });
  assert.equal(imported.success, true, imported.error);
  assert.equal((imported.data as any).imported[0].role, 'recording');
  assert.equal((imported.data as any).imported[0].type, 'audio/mpeg');
  const ownerDirectory = path.join(directory, createHash('sha256').update('owner').digest('hex').slice(0, 32));
  const audioFiles = await fs.readdir(path.join(ownerDirectory, 'assets'));
  assert.equal(audioFiles.length, 1);
  const snapshot = await fs.readFile(path.join(ownerDirectory, 'reference-video.json'), 'utf8');
  await bridge.run('owner', { op: 'consent', kind: 'voice', granted: false });
  assert.equal(await fs.readFile(path.join(ownerDirectory, 'reference-video.json'), 'utf8'), snapshot);
  assert.deepEqual(await fs.readFile(original), bytes);
  assert.deepEqual(await fs.readFile(path.join(ownerDirectory, 'assets', audioFiles[0])), bytes);
});
