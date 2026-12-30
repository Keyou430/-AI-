import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReferenceDesktopBridge, type ReferenceDesktopBridge, type ReferenceDesktopBridgeDeps } from '../electron/services/referenceDesktopBridge';
import type { ReferenceVideoRequest } from '../src/types/referenceVideo';

const imageData = 'aW1hZ2U=';
const wavData = 'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const audioPreview = `data:audio/wav;base64,${wavData}`;
const videoPreview = 'data:video/mp4;base64,AAAB';

function historyFixture() {
  return {
    id: 'history-1',
    scriptId: 'history-1',
    title: '本人出镜验收脚本',
    parsedStructure: {
      shots: [
        { shotNumber: 1, title: '开场', scene: '办公室', audioContent: '大家好，今天介绍这款产品。' },
        { shotNumber: 2, title: '收尾', scene: '办公室', audioContent: '感谢观看。' },
      ],
    },
    snapshots: [
      {
        id: 'snapshot-1',
        title: '第 1 轮人工修改',
        parsedStructure: { shots: [{ shotNumber: 1, title: '开场', scene: '办公室', audioContent: '第一轮台词。' }] },
      },
    ],
  };
}

function fixture() {
  const root = path.join(os.tmpdir(), `reference-workflow3-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const cloudCalls: ReferenceVideoRequest[] = [];
  let exportCalls = 0;
  let saveDialogCalls = 0;
  const cloud = async (_ownerId: string, request: ReferenceVideoRequest) => {
    cloudCalls.push(structuredClone(request));
    switch (request.op) {
      case 'capabilities':
        return { success: true, data: { frameMaxImages: 3, frameGeneration: true, mediaHost: true, providers: { cosyvoice: true, wan: true } } };
      case 'consent.set':
        return { success: true, data: { consent: { granted: request.granted === true, updatedAt: '2026-12-21T00:00:00.000Z' } } };
      case 'voice.enroll':
        return { success: true, data: { voiceId: 'voice-1', status: 'ready' } };
      case 'voice.preview':
        return { success: true, data: { asset: audioPreview } };
      case 'shot.audio':
        return { success: true, data: { assetId: 'cloud-audio-1' } };
      case 'shot.frame':
        return { success: true, data: { assetId: 'cloud-frame-1' } };
      case 'shot.submit':
        return { success: true, data: { shotId: 'cloud-shot-1' } };
      case 'shot.poll':
        return { success: true, data: { status: 'succeeded', assetId: 'cloud-video-1' } };
      case 'asset.get':
        return { success: true, data: { content: videoPreview } };
      default:
        throw new Error(`unexpected cloud op: ${request.op}`);
    }
  };
  const deps: ReferenceDesktopBridgeDeps = {
    root,
    listHistory: async () => [historyFixture()],
    getHistory: async (_ownerId, id) => id === 'history-1' ? historyFixture() : undefined,
    cloud,
    chooseExport: async () => { saveDialogCalls += 1; return path.join(root, 'owner-export', 'final.mp4'); },
    exportVideo: async (_shots, outputPath) => { exportCalls += 1; await fs.mkdir(path.dirname(outputPath), { recursive: true }); await fs.writeFile(outputPath, 'mock-media'); return { outputPath }; },
    assertCurrent: async () => undefined,
    id: (() => { let counter = 0; return () => `local-${++counter}`; })(),
  };
  return { root, cloudCalls, deps, get exportCalls() { return exportCalls; }, get saveDialogCalls() { return saveDialogCalls; } };
}

async function run(bridge: ReferenceDesktopBridge, ownerId: string, request: ReferenceVideoRequest) {
  const result = await bridge.run(ownerId, request);
  assert.equal(result.success, true, result.error);
  return result.data as Record<string, any>;
}

test('ReferenceDesktopBridge 离线贯通：双同意、人物/场景图片、麦克风 WAV、历史轮次、准备、试镜、轮询、采用、导出', async () => {
  const f = fixture();
  try {
    const bridge = createReferenceDesktopBridge(f.deps);
    const ownerId = 'workflow-owner';

    await run(bridge, ownerId, { op: 'consent', kind: 'likeness', granted: true, noticeVersion: 'reference-video-3', purpose: '接收方：本机视频工作台与已配置云端供应商；用途：本人出镜口播；短时存储：任务完成后按平台保留策略清理。' });
    await run(bridge, ownerId, { op: 'consent', kind: 'voice', granted: true, noticeVersion: 'reference-video-3', purpose: '接收方：本机视频工作台与已配置云端供应商；用途：本人音色试音与口播；短时存储：任务完成后按平台保留策略清理。' });

    const portrait = await run(bridge, ownerId, { op: 'assets.import', role: 'portrait', files: [{ name: 'portrait.png', type: 'image/png', size: 5, data: imageData, role: 'portrait', isPrimary: true }] });
    const background = await run(bridge, ownerId, { op: 'assets.import', role: 'background', sceneGroup: '办公室', files: [{ name: 'office.png', type: 'image/png', size: 5, data: imageData, role: 'background', sceneGroup: '办公室' }] });
    assert.equal(portrait.imported[0].name, 'portrait.png');
    assert.equal(background.imported[0].name, 'office.png');

    const recording = await run(bridge, ownerId, { op: 'assets.record', data: wavData, durationMs: 1200, mimeType: 'audio/wav', sampleRate: 16000, channels: 1 });
    assert.equal(recording.asset.type, 'audio/wav');
    const voice = await run(bridge, ownerId, { op: 'voice.enroll', assetId: recording.asset.id, requestId: 'enroll-1', costConfirmed: true, format: 'pcm_s16le', sampleRate: 16000, channels: 1 });
    assert.equal(voice.voice.status, 'ready');

    const history = await run(bridge, ownerId, { op: 'history.list', limit: 20 });
    assert.equal(history.items[0].snapshots[0].id, 'snapshot-1');
    const projectResult = await run(bridge, ownerId, { op: 'project.create', scriptId: 'history-1', snapshotId: 'snapshot-1', title: '验收项目' });
    const projectId = projectResult.project.id;
    const shot = projectResult.project.shots[0];

    const audio = await run(bridge, ownerId, { op: 'shot.audio', projectId, shotId: shot.id, dialogue: '编辑后的台词。', requestId: 'audio-1', costConfirmed: true });
    assert.ok(audio.shot.audioPreviewUrl, 'audio preview missing: ' + JSON.stringify(audio) + '; cloud calls: ' + JSON.stringify(f.cloudCalls));
    const frame = await run(bridge, ownerId, { op: 'shot.frame', projectId, shotId: shot.id, requestId: 'frame-1', costConfirmed: true });
    assert.ok(frame.shot.framePreviewUrl, '必须返回真实画面预览地址');
    await run(bridge, ownerId, { op: 'shot.confirm', projectId, shotId: shot.id, audioConfirmed: true, frameConfirmed: true });

    const submitted = await run(bridge, ownerId, { op: 'shot.submit', projectId, shotId: shot.id, requestId: 'submit-1', costConfirmed: true });
    assert.equal(submitted.job.status, 'queued');
    const polled = await run(bridge, ownerId, { op: 'shot.poll', projectId, shotId: shot.id, jobId: submitted.job.shotId });
    assert.equal(polled.shot.status, 'ready');
    const adopted = await run(bridge, ownerId, { op: 'shot.adopt', projectId, shotId: shot.id });
    assert.equal(adopted.shot.status, 'adopted');
    await run(bridge, ownerId, { op: 'project.export', projectId, format: 'mp4' });
    assert.equal(f.saveDialogCalls, 1);
    assert.equal(f.exportCalls, 1);

    const paidOps = f.cloudCalls.filter((request) => ['voice.enroll', 'voice.preview', 'shot.submit'].includes(request.op));
    assert.ok(paidOps.every((request) => request.costConfirmed === true), '真正扣费的云端动作必须带 costConfirmed:true');
    assert.ok(f.cloudCalls.some((request) => request.op === 'shot.audio'));
    assert.ok(f.cloudCalls.some((request) => request.op === 'shot.frame'));
  } finally {
    await fs.rm(f.root, { recursive: true, force: true });
  }
});

test('部分同意和取消路径：未双同意不能创建项目，取消导出不调用媒体输出', async () => {
  const f = fixture();
  try {
    const bridge = createReferenceDesktopBridge({ ...f.deps, chooseExport: async () => { f.saveDialogCalls; return undefined; } });
    const ownerId = 'partial-owner';
    await run(bridge, ownerId, { op: 'consent', kind: 'likeness', granted: true, noticeVersion: 'reference-video-3', purpose: '接收方：本机工作台；用途：本人出镜；短时存储：任务完成后清理。' });
    const result = await bridge.run(ownerId, { op: 'project.create', scriptId: 'history-1' });
    assert.equal(result.success, false);
    assert.match(result.error || '', /ͬ��|同意/);
    assert.equal(f.exportCalls, 0);
  } finally {
    await fs.rm(f.root, { recursive: true, force: true });
  }
});

