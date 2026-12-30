import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createReferenceDesktopBridge, type ReferenceDesktopBridgeDeps, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';
import { ReferenceAssetsPanel } from '../src/components/reference/ReferenceAssetsPanel';
import type { ReferenceVideoAsset } from '../src/types/referenceVideo';

const owner = 'recording-recovery-owner';
const wav = 'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII=';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-recording-recovery-'));
  const calls: string[] = [];
  const deps: ReferenceDesktopBridgeDeps = {
    root, listHistory: async () => [], getHistory: async () => undefined,
    exportVideo: async () => ({ outputPath: path.join(root, 'unused.mp4') }),
    providerConfigured: () => true,
    cloud: async (_owner, request) => {
      calls.push(String(request.op));
      switch (request.op) {
        case 'capabilities': return { providers: { cosyvoice: true, wan: true }, frameGeneration: true, mediaHost: true };
        case 'consent.get': return { portrait: { granted: true }, voice: { granted: true } };
        case 'consent.set': return { consent: { granted: request.granted === true } };
        case 'voice.enroll': return { voiceId: 'offline-test-voice', status: 'ready' };
        default: throw new Error('Unexpected mocked operation: ' + String(request.op));
      }
    },
  };
  const bridge = createReferenceDesktopBridge(deps);
  const run = async (request: ReferenceVideoRequest, service = bridge) => {
    const response = await service.run(owner, request);
    assert.equal(response.success, true, response.error);
    return response.data as any;
  };
  await run({ op: 'consent', kind: 'likeness', granted: true });
  await run({ op: 'consent', kind: 'voice', granted: true });
  const ownerDirectory = path.join(root, createHash('sha256').update(owner).digest('hex').slice(0, 32));
  return { root, deps, bridge, run, calls, ownerDirectory, close: () => fs.rm(root, { recursive: true, force: true }) };
}

test('有效录音在重启后仍可预览，不会被当成失效素材', async () => {
  const f = await fixture();
  try {
    const { asset } = await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    const restarted = createReferenceDesktopBridge(f.deps);
    const result = await f.run({ op: 'asset.preview', assetId: asset.id }, restarted);
    assert.equal(result.asset.previewUrl, 'data:audio/wav;base64,' + wav);
    assert.notEqual(result.asset.status, 'failed');
    assert.equal(f.calls.includes('voice.enroll'), false);
  } finally { await f.close(); }
});

test('撤回并重新同意后重启，失效录音预览返回状态而不是 ENOENT', async () => {
  const f = await fixture();
  try {
    const { asset } = await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    await f.run({ op: 'consent', kind: 'voice', granted: false });
    await f.run({ op: 'consent', kind: 'voice', granted: true });
    const restarted = createReferenceDesktopBridge(f.deps);
    const result = await f.run({ op: 'asset.preview', assetId: asset.id }, restarted);
    assert.equal(result.asset.status, 'failed');
    assert.equal(result.asset.previewUrl, undefined);
    assert.equal(f.calls.includes('voice.enroll'), false);
  } finally { await f.close(); }
});

test('磁盘录音缺失时标记失效，重启后保留图片和原分镜', async () => {
  const f = await fixture();
  try {
    const imported = await f.run({ op: 'assets.import', role: 'portrait', files: [{ name: 'portrait.png', type: 'image/png', data: png, role: 'portrait' }] });
    const project = await f.run({ op: 'project.create', source: 'text', content: '录音文件丢失不应删除原有分镜。' });
    const { asset } = await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    await fs.unlink(path.join(f.ownerDirectory, 'assets', asset.id + '.wav'));
    const restarted = createReferenceDesktopBridge(f.deps);
    const result = await f.run({ op: 'asset.preview', assetId: asset.id }, restarted);
    assert.equal(result.asset.status, 'failed');
    assert.equal(result.asset.previewUrl, undefined);
    const state = await f.run({ op: 'state' }, createReferenceDesktopBridge(f.deps));
    assert.equal(state.assets.find((item: ReferenceVideoAsset) => item.id === asset.id).status, 'failed');
    assert.ok(state.assets.some((item: ReferenceVideoAsset) => item.id === imported.assets[0].id));
    assert.equal(state.project.id, project.project.id);
  } finally { await f.close(); }
});

test('缺失录音在收费预留前失败，不向供应商登记，也不占用 requestId', async () => {
  const f = await fixture();
  try {
    const { asset } = await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    await fs.unlink(path.join(f.ownerDirectory, 'assets', asset.id + '.wav'));
    const response = await f.bridge.run(owner, { op: 'voice.enroll', assetId: asset.id, requestId: 'missing-recording', costConfirmed: true });
    assert.equal(response.success, false);
    assert.match(String(response.error), /重新录音/);
    assert.doesNotMatch(String(response.error), /ENOENT|AppData|assets[\/]/);
    assert.equal(f.calls.includes('voice.enroll'), false);
    const store = JSON.parse(await fs.readFile(path.join(f.ownerDirectory, 'reference-video.json'), 'utf8'));
    assert.equal(store.paidRequests?.['missing-recording'], undefined);
  } finally { await f.close(); }
});

test('缺失预览仍保持账号隔离，其他账号不能取得素材', async () => {
  const f = await fixture();
  try {
    const { asset } = await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav });
    const response = await f.bridge.run('other-owner', { op: 'asset.preview', assetId: asset.id });
    assert.equal(response.success, false);
  } finally { await f.close(); }
});

function renderAssets(assets: ReferenceVideoAsset[]) {
  const noop = () => {};
  return renderToStaticMarkup(React.createElement(ReferenceAssetsPanel, {
    consent: { likeness: true, voice: true }, assets, busy: false, inFlight: false, configured: true,
    sceneGroup: '', setSceneGroup: noop, recording: false, recordingMs: 0, enrolled: false, referenceVideoSupported: false,
    onImportMedia: noop, onExtractVoice: noop, onPreviewMedia: noop, onConsent: noop, onFiles: noop,
    onRemove: noop, onRecord: noop, onEnroll: noop, onNext: noop, onVoicePreview: noop,
  }));
}
const validRecording: ReferenceVideoAsset = { id: 'valid-recording', name: 'recording.wav', type: 'audio/wav', size: 44, role: 'recording', status: 'uploaded', previewUrl: 'data:audio/wav;base64,' + wav };
const failedRecording: ReferenceVideoAsset = { ...validRecording, id: 'failed-recording', status: 'failed', previewUrl: 'data:audio/wav;base64,ZmFpbGVk' };

test('界面忽略最后一条失效录音，不遮挡较早的有效录音', () => {
  const html = renderAssets([validRecording, failedRecording]);
  assert.ok(html.includes(validRecording.previewUrl!));
  assert.equal(html.includes(failedRecording.previewUrl!), false);
});

test('只有失效录音时显示重新采样入口，不展示已清理的回听内容', () => {
  const html = renderAssets([failedRecording]);
  assert.equal(html.includes(failedRecording.previewUrl!), false);
  assert.ok(html.includes('麦克风录样'));
});
