import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createReferenceDesktopBridge, type ReferenceDesktopBridgeDeps, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII=';
const wav = 'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const video = Buffer.from('isolated-generated-video');
const newline = String.fromCharCode(10);

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-user-flow3-'));
  const calls: Record<string, unknown>[] = [];
  let historyReads = 0, exports = 0, canceled = false;
  const history = { id: 'history', title: '已有脚本', parsedStructure: { shots: [{ shotNumber: 1, scene: '办公室', audioContent: '历史中的原始台词。' }] }, snapshots: [{ id: 'snapshot', parsedStructure: { shots: [{ shotNumber: 1, audioContent: '历史快照台词。' }] } }] };
  const deps: ReferenceDesktopBridgeDeps = {
    root, listHistory: async () => [history],
    getHistory: async (_owner, id) => { historyReads++; return id === 'history' ? history : undefined; },
    chooseExport: async () => canceled ? undefined : path.join(root, 'downloads', 'selected.mp4'),
    exportVideo: async (shots, outputPath) => { exports++; assert.ok(shots.length); await fs.mkdir(path.dirname(outputPath), { recursive: true }); await fs.writeFile(outputPath, video); return { outputPath }; },
    cloud: async (_owner, request) => {
      calls.push(structuredClone(request));
      switch(request.op) {
        case 'capabilities': return { routingVersion: 1, providers: { cosyvoice: true, wan: true }, frameGeneration: true, mediaHost: true, videoRiskRequired: true };
        case 'consent.get': return { portrait: { granted: true }, voice: { granted: true } };
        case 'consent.set': return { consent: { granted: request.granted === true } };
        case 'voice.enroll': return { voiceId: 'voice-fixture' };
        case 'shot.audio': return { assetId: 'audio-fixture', content: 'data:audio/wav;base64,' + wav };
        case 'shot.frame': return { assetId: 'frame-fixture', content: 'data:image/png;base64,' + png };
        case 'shot.submit': { if(request.riskConfirmed !== true) throw new Error('risk-confirmation-required'); return { shotId: 'cloud-shot' }; }
        case 'shot.poll': return { status: 'succeeded', assetId: 'video-fixture' };
        case 'asset.get': return { content: 'data:video/mp4;base64,' + video.toString('base64') };
        default: throw new Error('Unexpected cloud operation ' + request.op);
      }
    },
  };
  const bridge = createReferenceDesktopBridge(deps);
  const run = async (request: ReferenceVideoRequest, owner = 'owner') => { const response = await bridge.run(owner, request); assert.equal(response.success, true, response.error); return response.data as any; };
  const consent = async () => { await run({ op: 'consent', kind: 'likeness', granted: true }); await run({ op: 'consent', kind: 'voice', granted: true }); };
  const importImage = (name: string, role = 'background', sceneGroup?: string) => run({ op: 'assets.import', role, sceneGroup, files: [{ name, type: 'image/png', data: png, role, sceneGroup }] });
  const project = async () => { await consent(); return (await run({ op: 'project.create', source: 'history', scriptId: 'history' })).project; };
  const prepared = async () => {
    const p = await project(); const shotId = p.shots[0].id; await importImage('portrait.png', 'portrait');
    const audio = await run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    await run({ op: 'voice.enroll', assetId: audio.asset.id, requestId: 'voice', costConfirmed: true });
    await run({ op: 'shot.audio', projectId: p.id, shotId, requestId: 'audio', costConfirmed: true });
    await run({ op: 'shot.frame', projectId: p.id, shotId, requestId: 'frame', costConfirmed: true });
    return { projectId: p.id, shotId };
  };
  const rendered = async () => {
    const ids = await prepared();
    await run({ op: 'shot.confirm', ...ids, audioConfirmed: true, frameConfirmed: true });
    await run({ op: 'shot.submit', ...ids, requestId: 'submit', costConfirmed: true, riskConfirmed: true });
    const result = await run({ op: 'shot.poll', ...ids });
    return { ...ids, shot: result.shot };
  };
  return { root, deps, bridge, run, consent, importImage, project, prepared, rendered, calls, get historyReads() { return historyReads; }, get exports() { return exports; }, cancel: () => { canceled = true; }, close: () => fs.rm(root, { recursive: true, force: true }) };
}

test('人像与其他参考图保持分类、缩略图和账号隔离，刷新不丢元信息', async () => {
  const f = await fixture(); try {
    await f.importImage('本人正面.png', 'portrait'); await f.importImage('产品.png');
    const state = await f.run({ op: 'state' });
    assert.equal(state.assets[0].role, 'portrait'); assert.equal(state.assets[1].role, 'background');
    assert.equal(state.videoRiskRequired, true);
    const preview = await f.run({ op: 'asset.preview', assetId: state.assets[0].id });
    assert.ok(preview.asset.previewUrl.startsWith('data:image/png;base64,'));
    assert.equal(JSON.stringify(state.assets).includes('relativePath'), false);
    const denied = await f.bridge.run('other-owner', { op: 'asset.preview', assetId: state.assets[0].id }); assert.equal(denied.success, false);
    const restored = await createReferenceDesktopBridge(f.deps).run('owner', { op: 'state' }); assert.equal((restored.data as any).assets[1].role, 'background');
  } finally { await f.close(); }
});

test('直接粘贴创建独立项目，保留逐字台词且不依赖历史库', async () => {
  const f = await fixture(); try {
    await f.consent(); const lines = ['大家好，这是我的产品。', '第二段内容，不要自动改写。'];
    const { project } = await f.run({ op: 'project.create', source: 'text', content: lines.join(newline + newline), title: '自备口播' });
    assert.equal(project.source, 'text'); assert.equal(project.scriptId, ''); assert.equal(f.historyReads, 0);
    assert.deepEqual(project.shots.map((shot: any) => shot.dialogue), lines);
    const longText = '口播内容。'.repeat(80); const split = await f.run({ op: 'project.create', source: 'text', content: longText });
    assert.ok(split.project.shots.length > 1); assert.equal(split.project.shots.map((s: any) => s.dialogue).join(''), longText);
    for(const content of ['', '   ', '字'.repeat(10001)]) { const response = await f.bridge.run('owner', { op: 'project.create', source: 'text', content }); assert.equal(response.success, false); }
    const wrongSnapshot = await f.bridge.run('owner', { op: 'project.create', source: 'history', scriptId: 'history', snapshotId: 'missing' }); assert.equal(wrongSnapshot.success, false);
  } finally { await f.close(); }
});

test('未分组背景和物品均进入生成，场景分组仅用于指定镜头', async () => {
  const f = await fixture(); try {
    const p = await f.project(); await f.importImage('本人.png', 'portrait'); await f.importImage('背景.png'); await f.importImage('物品.png'); await f.importImage('办公室.png', 'background', '办公室'); await f.importImage('室外.png', 'background', '室外');
    await f.run({ op: 'shot.frame', projectId: p.id, shotId: p.shots[0].id, requestId: 'frame-global', costConfirmed: true });
    const request = f.calls.find(call => call.op === 'shot.frame')!; assert.equal((request.imageDataUrls as string[]).length, 4);
  } finally { await f.close(); }
});

test('参考图上限和非法文件在写入前拒绝，不默默截断或把音频当人像', async () => {
  const f = await fixture(); try {
    const invalid = await f.bridge.run('owner', { op: 'assets.import', role: 'portrait', files: [{ name: 'audio.wav', type: 'audio/wav', data: wav }] }); assert.equal(invalid.success, false);
    for(let index=0;index<10;index++) await f.importImage(index + '.png', index === 0 ? 'portrait' : 'background');
    const over = await f.bridge.run('owner', { op: 'assets.import', role: 'background', files: [{ name: 'extra.png', type: 'image/png', data: png }] }); assert.equal(over.success, false);
    assert.equal((await f.run({ op: 'state' })).assets.length, 10);
  } finally { await f.close(); }
});

test('音频和画面分别确认，修改台词撤销旧预览与生成结果且拒绝任意路径补丁', async () => {
  const f = await fixture(); try {
    const ids = await f.prepared(); let shot = (await f.run({ op: 'state' })).project.shots[0];
    assert.equal(shot.audioPrepared, true); assert.equal(shot.framePrepared, true); assert.equal(shot.dialogue, '历史中的原始台词。');
    shot = (await f.run({ op: 'shot.confirm', ...ids, audioConfirmed: true })).shot; assert.equal(shot.audioConfirmed, true); assert.notEqual(shot.frameConfirmed, true);
    const malformed = await f.bridge.run('owner', { op: 'shot.update', ...ids, patch: { videoPath: path.join(f.root, 'untrusted.mp4'), status: 'adopted' } }); assert.equal(malformed.success, false);
    await f.run({ op: 'shot.update', ...ids, patch: { dialogue: '修改后的逐字台词。' } }); shot = (await f.run({ op: 'state' })).project.shots[0];
    assert.equal(shot.dialogue, '修改后的逐字台词。'); assert.notEqual(shot.audioConfirmed, true); assert.notEqual(shot.frameConfirmed, true); assert.notEqual(shot.audioPrepared, true); assert.notEqual(shot.framePrepared, true);
    assert.equal(shot.videoPreviewUrl, undefined);
  } finally { await f.close(); }
});

test('HappyWan 风险确认贯通到云端，生成结果能在软件中预览并保存', async () => {
  const f = await fixture(); try {
    const result = await f.rendered(); assert.equal(f.calls.find(call => call.op === 'shot.submit')?.riskConfirmed, true);
    assert.ok(result.shot.videoPreviewUrl.startsWith('data:video/mp4;base64,'));
    const saved = await f.run({ op: 'shot.download', projectId: result.projectId, shotId: result.shotId }); assert.ok(path.isAbsolute(saved.download)); assert.deepEqual(await fs.readFile(saved.download), video);
    f.cancel(); const canceled = await f.run({ op: 'shot.download', projectId: result.projectId, shotId: result.shotId }); assert.equal(canceled.canceled, true);
  } finally { await f.close(); }
});

test('全部镜头采用后本地合成预览并导出，预览与下载不重复调用生成模型', async () => {
  const f = await fixture(); try {
    const result = await f.rendered(); const pending = await f.bridge.run('owner', { op: 'project.preview', projectId: result.projectId }); assert.equal(pending.success, false);
    await f.run({ op: 'shot.adopt', projectId: result.projectId, shotId: result.shotId }); const calls = f.calls.length;
    const preview = await f.run({ op: 'project.preview', projectId: result.projectId }); assert.ok(preview.previewUrl.startsWith('data:video/mp4;base64,'));
    const exported = await f.run({ op: 'project.export', projectId: result.projectId, format: 'mp4' }); assert.deepEqual(await fs.readFile(exported.download), video); assert.equal(f.calls.length, calls);
  } finally { await f.close(); }
});

test('移除参考图撤销画面，允许移除本机录样但保护他人和生成素材', async () => {
  const f = await fixture(); try {
    const ids = await f.prepared(); const before = await f.run({ op: 'state' }); const image = before.assets.find((a: any) => a.role === 'portrait');
    const removed = await f.run({ op: 'assets.remove', assetId: image.id }); assert.ok(!removed.assets.some((a: any) => a.id === image.id)); assert.notEqual(removed.project.shots[0].framePrepared, true);
    const recording = before.assets.find((a: any) => a.role === 'recording');
    assert.equal((await f.bridge.run('other-owner', { op: 'assets.remove', assetId: recording.id })).success, false);
    const removedRecording = await f.run({ op: 'assets.remove', assetId: recording.id }); assert.ok(!removedRecording.assets.some((a: any) => a.id === recording.id));
    const generatedAudio = before.assets.find((a: any) => a.type === 'audio/wav' && a.role !== 'recording');
    assert.equal((await f.bridge.run('owner', { op: 'assets.remove', assetId: generatedAudio.id })).success, false);
    const submitted = await f.bridge.run('owner', { op: 'shot.submit', ...ids, requestId: 'stale', costConfirmed: true, riskConfirmed: true }); assert.equal(submitted.success, false);
  } finally { await f.close(); }
});


test('远端同意必须同步持久化，避免界面已同意但本地拒绝建项目', async () => {
  const f = await fixture(); try {
    const state = await f.run({ op: 'state' }); assert.equal(state.consent.likeness, true); assert.equal(state.consent.voice, true);
    const project = await f.run({ op: 'project.create', source: 'text', content: '远端同意恢复后的口播。' }); assert.equal(project.project.shots[0].dialogue, '远端同意恢复后的口播。');
    const restarted = createReferenceDesktopBridge({ ...f.deps, cloud: undefined });
    const saved = await restarted.run('owner', { op: 'state' }); assert.equal((saved.data as any).consent.likeness, true);
  } finally { await f.close(); }
});

test('远端明确撤回不能被本地旧同意覆盖，刷新后禁止继续生成', async () => {
  const f = await fixture(); try {
    await f.consent(); const cloud = f.deps.cloud!;
    f.deps.cloud = async (owner, request) => request.op === 'consent.get' ? { portrait: { granted: false }, voice: { granted: true } } : cloud(owner, request);
    const state = await f.run({ op: 'state' }); assert.equal(state.consent.likeness, false);
    const denied = await f.bridge.run('owner', { op: 'project.create', source: 'text', content: '不得继续生成。' }); assert.equal(denied.success, false);
  } finally { await f.close(); }
});

test('本地撤回即使云端失败也保持生效，只有重新明确同意才能解除', async () => {
  const f = await fixture(); try {
    await f.consent(); const cloud = f.deps.cloud!;
    f.deps.cloud = async (owner, request) => { if (request.op === 'consent.set' && request.granted === false) throw new Error('isolated-offline-revoke'); return cloud(owner, request); };
    const revoke = await f.bridge.run('owner', { op: 'consent', kind: 'likeness', granted: false }); assert.equal(revoke.success, false);
    const restarted = createReferenceDesktopBridge(f.deps);
    const state = await restarted.run('owner', { op: 'state' }); assert.equal((state.data as any).consent.likeness, false);
    const denied = await restarted.run('owner', { op: 'project.create', source: 'text', content: '撤回未同步也不应生成。' }); assert.equal(denied.success, false);
    const grant = await restarted.run('owner', { op: 'consent', kind: 'likeness', granted: true }); assert.equal(grant.success, true);
    const restored = await restarted.run('owner', { op: 'state' }); assert.equal((restored.data as any).consent.likeness, true);
  } finally { await f.close(); }
});
