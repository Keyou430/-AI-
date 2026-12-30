import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { ReferenceAssetsPanel } from '../src/components/reference/ReferenceAssetsPanel';
import { ReferenceVoicePanel } from '../src/components/reference/ReferenceVoicePanel';
import { ReferenceVoiceImport } from '../src/components/reference/ReferenceVoiceImport';
import type { ReferenceVideoAsset } from '../src/types/referenceVideo';

const view = fs.readFileSync('src/views/ReferenceVideoView.tsx', 'utf8');
const source: ReferenceVideoAsset = { id: 'source', name: 'source.mp4', type: 'video/mp4', role: 'voiceSource', durationMs: 10000, status: 'local' };
const oldRecording: ReferenceVideoAsset = { id: 'old-audio', name: 'old.wav', type: 'audio/wav', role: 'recording', durationMs: 5000, status: 'local', previewUrl: 'data:audio/wav;base64,UklGRg==' };
const newRecording = { ...oldRecording, id: 'new-audio', name: 'new.wav' };
const props: Parameters<typeof ReferenceAssetsPanel>[0] = {
  nativeAudio: true, assets: [source, oldRecording], busy: false, inFlight: false, configured: true,
  sceneGroup: '', setSceneGroup() {}, recording: false, recordingMs: 0, enrolled: false,
  onImportMedia() {}, onExtractVoice() {}, onPreviewMedia() {}, onFiles() {}, onRemove() {},
  onRecord() {}, onEnroll() {}, onNext() {}, onVoicePreview() {}, onRefreshVoice() {}, onRecoverVoice() {},
};
const text = (markup: string) => markup.replace(/<[^>]*>/g, '');
const buttonLabels = (markup: string) => markup.split('</button>').filter(part => part.includes('<button')).map(part => text(part.slice(part.lastIndexOf('<button'))));
const renderAssets = (overrides: Partial<typeof props> = {}) => renderToStaticMarkup(createElement(ReferenceAssetsPanel, { ...props, ...overrides }));
const tree = ts.createSourceFile('ReferenceVideoView.tsx', view, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function functionSource(name: string): string {
  let found: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit); }
  visit(tree); assert.ok(found, name); return found.getText(tree);
}
const compiled = ts.transpileModule(['run', 'syncState', 'extractVoice'].map(functionSource).join(String.fromCharCode(10)), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

test('素材准备区删除重复说明，仍保留格式大小限制和录音指导', () => {
  const markup = text(renderAssets());
  for (const removed of ['修改参考图会撤销', '不会自动重新收费生成', '录样最长', '具体录样格式', '不会把这个视频', '自动登记音色或收费', '自动替换已登记', '所有分镜共用', '修改它们只撤销', '不删除电脑原文件']) assert.ok(!markup.includes(removed), removed);
  for (const required of ['最多 50 张', '30 MiB', 'PNG、JPEG、WebP', '2～45 秒', '15 MiB', '保持环境安静']) assert.ok(markup.includes(required), required);
  for (const name of ['importMedia', 'extractVoice', 'stopRecording', 'removeAsset']) {
    const body = functionSource(name);
    for (const removed of ['回听后登记音色', '回听后再登记音色', '尚未上传', '现有音色不会自动替换', '没有重新提交生成']) assert.ok(!body.includes(removed), name + ': ' + removed);
  }
});

test('当前原生入口不显示登记或云端试听按钮，旧兼容按钮和录制计时上限不变', () => {
  assert.ok(view.includes('<ReferenceAssetsPanel nativeAudio '));
  for (const status of [undefined, 'pending', 'ready', 'failed'] as const) {
    const markup = renderAssets({ enrolled: true, voice: status ? { voiceId: 'legacy-voice', status } : undefined });
    const labels = buttonLabels(markup);
    for (const hidden of ['登记音色', '生成音色试听', '检查/恢复音色绑定', '刷新音色状态']) assert.ok(!labels.includes(hidden), hidden);
    assert.ok(text(markup).includes('0.0 / 45.0 秒'));
    assert.ok(labels.includes('重新录音'));
  }
  assert.ok(buttonLabels(renderAssets({ assets: [] })).includes('麦克风录音'));
  const legacy = renderToStaticMarkup(createElement(ReferenceVoicePanel, { nativeAudio: false, busy: false, recording: false, recordingMs: 0, enrolled: false, canUseVoice: true, onRecord() {}, onEnroll() {}, onPreview() {} }));
  assert.ok(buttonLabels(legacy).includes('登记音色'));
  assert.ok(text(legacy).includes('0.0 / 60.0 秒'));
});

test('提取区域只显示各模式真实片段范围，保留提取按钮', () => {
  for (const nativeAudio of [true, false]) {
    const markup = renderToStaticMarkup(createElement(ReferenceVoiceImport, { nativeAudio, source, disabled: false, onImport() {}, onRemove() {}, onExtract() {} }));
    assert.ok(text(markup).includes(nativeAudio ? '提取片段请选择 2～45 秒。' : '提取片段请选择 5～60 秒。'));
    for (const removed of ['登记音色', '自动替换', '不会把这个视频', '或收费']) assert.ok(!text(markup).includes(removed), removed);
    assert.ok(buttonLabels(markup).includes(nativeAudio ? '提取并使用' : '提取为录样并回听'));
  }
});

// 执行页面真实处理函数，以旧录样已选中为起点，避免只验证源码里出现了setter。
function fixture(fail?: 'extract' | 'state' | 'unmounted') {
  const calls: Array<{ op: string; input: any }> = [], errors: string[] = [], notices: string[] = [], events: string[] = [];
  const pending: Promise<unknown>[] = [];
  const context: any = {
    mounted: { current: true }, busyRef: { current: false }, referenceAudioId: oldRecording.id, assets: [oldRecording],
    setBusy() {}, setError(message: string) { if (message) errors.push(message); }, setNotice(message: string) { notices.push(message); }, notifyError() {},
    reportReferenceFailure: async (_label: string, error: Error) => error.message,
    hydrateAssets: async (items: ReferenceVideoAsset[]) => items,
    setAssets(items: ReferenceVideoAsset[]) { events.push('assets'); context.assets = items; },
    setReferenceAudioId(id: string) { events.push('select'); context.referenceAudioId = id; },
    callReferenceVideo: async (op: string, input: unknown) => {
      calls.push({ op, input });
      if (op === 'assets.voice.extract') { if (fail === 'extract') throw Error('提取失败'); return { asset: newRecording, assets: [oldRecording, newRecording] }; }
      if (op === 'state') { if (fail === 'state') throw Error('刷新失败'); if (fail === 'unmounted') context.mounted.current = false; return { assets: [oldRecording, newRecording], configured: true, completeConfigured: true }; }
      throw Error('禁止额外调用: ' + op);
    },
  };
  for (const setter of ['setStateChecked', 'setServiceError', 'setConfigurationIssues', 'setCompleteConfigured', 'setConfigured', 'setVideoRiskRequired', 'setReferenceVideoSupported', 'setVideoModel', 'setVoice', 'setProject', 'setHasRunningTask', 'setHasUnconfirmedRequest', 'setVoiceAudition']) context[setter] = () => {};
  const entry = vm.runInNewContext(compiled + '; ({run, extractVoice})', context);
  context.run = (label: string, action: () => Promise<void>) => { const result = entry.run(label, action); pending.push(result); return result; };
  return { context, calls, errors, notices, events, invoke: () => entry.extractVoice(source, 0, 5000), done: () => Promise.all(pending) };
}

test('提取成功后自动切换已选的旧录样，只执行本地提取和状态读取', async () => {
  const f = fixture(); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.equal(f.context.referenceAudioId, newRecording.id);
  assert.ok(f.context.assets.some((asset: ReferenceVideoAsset) => asset.id === newRecording.id));
  assert.deepEqual(f.calls.map(call => call.op), ['assets.voice.extract', 'state']);
  assert.ok(f.events.indexOf('assets') < f.events.indexOf('select'));
  assert.equal(f.notices.at(-1), '音色已保存并选用。');
});

test('提取失败、刷新失败或页面卸载时保持原参考声音，不触发云端登记', async () => {
  for (const fail of ['extract', 'state', 'unmounted'] as const) {
    const f = fixture(fail); f.invoke(); await f.done();
    assert.equal(f.context.referenceAudioId, oldRecording.id, fail);
    assert.ok(!f.events.includes('select'), fail);
    assert.equal(f.errors.length, fail === 'unmounted' ? 0 : 1, fail);
    assert.ok(!f.calls.some(call => call.op === 'voice.enroll' || call.op === 'voice.preview' || call.op === 'project.start'));
  }
});

test('快速重复点击仍沿用同步门闩，不重复提取或触发收费动作', async () => {
  const f = fixture(); f.invoke(); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.calls.map(call => call.op), ['assets.voice.extract', 'state']);
  assert.equal(f.context.referenceAudioId, newRecording.id);
});
