import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { ReferenceAssetsPanel } from '../src/components/reference/ReferenceAssetsPanel';
import { ReferenceVoicePanel } from '../src/components/reference/ReferenceVoicePanel';
import type { ReferenceVideoAsset } from '../src/types/referenceVideo';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const view = read('src/views/ReferenceVideoView.tsx');
function functionSource(file: string, name: string) {
  const tree = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit); }
  visit(tree); assert.ok(found, name); return found.getText(tree).replace(/^export /, '');
}
const first: ReferenceVideoAsset = { id: 'first', name: '第一种音色', type: 'audio/wav', role: 'recording', status: 'local', previewUrl: 'data:audio/wav;base64,UklGRg==' };
const second: ReferenceVideoAsset = { ...first, id: 'second', name: '第二种音色', previewUrl: 'data:audio/wav;base64,UklGRgAAAA==' };
const props: Parameters<typeof ReferenceAssetsPanel>[0] = {
  nativeAudio: true, referenceAudioId: first.id, assets: [first, second], busy: false, inFlight: false, configured: true,
  sceneGroup: '', setSceneGroup() {}, recording: false, recordingMs: 0, enrolled: false,
  onImportMedia() {}, onExtractVoice() {}, onPreviewMedia() {}, onFiles() {}, onRemove() {},
  onRecord() {}, onEnroll() {}, onNext() {}, onVoicePreview() {}, onRenameRecording: async () => true,
};

test('数字人可见名称统一，旧名称和过时拆镜提示不再出现在当前界面', () => {
  for (const file of ['src/views/ReferenceVideoView.tsx', 'src/components/Sidebar.tsx', 'src/components/ProviderSettingsForm.tsx', 'src/components/ReferenceProviderFields.tsx']) {
    assert.ok(read(file).includes('数字人'), file); assert.ok(!read(file).includes('本人出镜'), file);
  }
  for (const removed of ['Reference Video', '模型档位', '原生字幕重点词', '最近一次规划的完整提示词', '按原授权核查并继续', '整片原生口播']) assert.ok(!view.includes(removed), removed);
  assert.ok(!read('src/components/reference/ReferenceFields.tsx').includes('按段落或长度拆镜头'));
  assert.ok(view.includes('selectReferenceAudio(event.target.value)'));
});

test('素材区显示已保存音色、名称和当前音色，预览跟随参数选择而非最后一条', () => {
  const markup = renderToStaticMarkup(createElement(ReferenceAssetsPanel, props));
  assert.match(markup, /已保存音色/); assert.match(markup, /重命名音色 第一种音色/);
  assert.ok(markup.includes('第一种音色（当前音色）'));
  assert.ok(markup.includes(first.previewUrl!)); assert.ok(!markup.includes(second.previewUrl!));
  for (const removed of ['登记音色', '生成音色试听', '本机录样文件', '场景组', '原生口播']) assert.ok(!markup.includes(removed), removed);
  assert.equal((markup.match(/仅在提交生成时按需发送/g) || []).length, 1);
});

const viewFunctions = ['run', 'syncState', 'renameRecording', 'selectReferenceAudio'];
const compiled = ts.transpileModule(viewFunctions.map(name => functionSource('src/views/ReferenceVideoView.tsx', name)).join(String.fromCharCode(10)), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function fixture(failure = false, mounted = true) {
  const calls: string[] = [], errors: string[] = [], pending: Promise<unknown>[] = [];
  const context: any = {
    assets: [first, second], referenceAudioId: first.id, busyRef: { current: false }, mounted: { current: mounted },
    setBusy() {}, setNotice() {}, notifyError() {},
    setError(value: string) { if (value) errors.push(value); },
    reportReferenceFailure: async (_label: string, error: Error) => error.message,
    hydrateAssets: async (items: ReferenceVideoAsset[]) => items,
    setAssets(value: any) { context.assets = typeof value === 'function' ? value(context.assets) : value; },
    setReferenceAudioId(value: string) { context.referenceAudioId = value; },
    callReferenceVideo: async (op: string) => {
      calls.push(op); await Promise.resolve(); if (failure) throw Error('模拟保存失败');
      if (op === 'assets.rename') return { asset: { ...first, name: '新名称' } };
      if (op === 'voice.select') return { referenceAudioId: second.id };
      if (op === 'state') return { referenceAudioId: second.id, assets: [first, second] };
      throw Error('禁止额外调用: ' + op);
    },
  };
  for (const setter of ['setStateChecked', 'setServiceError', 'setConfigurationIssues', 'setCompleteConfigured', 'setConfigured', 'setVideoRiskRequired', 'setReferenceVideoSupported', 'setVideoModel', 'setVoice', 'setProject', 'setHasRunningTask', 'setHasUnconfirmedRequest', 'setVoiceAudition']) context[setter] = () => {};
  const entry = vm.runInNewContext(compiled + '; ({run, syncState, renameRecording, selectReferenceAudio})', context);
  context.run = (label: string, action: () => Promise<void>) => { const result = entry.run(label, action); pending.push(result); return result; };
  return { context, entry, calls, errors, done: () => Promise.all(pending) };
}

test('命名成功只更新名称，保留预览和当前选择；失败或卸载不假成功', async () => {
  const f = fixture(); assert.equal(await f.entry.renameRecording(first, '新名称'), true);
  assert.equal(f.context.assets[0].name, '新名称'); assert.equal(f.context.assets[0].previewUrl, first.previewUrl);
  assert.equal(f.context.referenceAudioId, first.id); assert.deepEqual(f.calls, ['assets.rename']);
  for (const [failure, mounted] of [[true, true], [false, false]]) {
    const denied = fixture(failure, mounted); assert.equal(await denied.entry.renameRecording(first, '新名称'), false);
    assert.equal(denied.context.assets[0].name, first.name);
  }
});

test('选择音色只在保存成功后切换，快速双击仍被同步门闩拦截', async () => {
  const f = fixture(); f.entry.selectReferenceAudio(second.id); f.entry.selectReferenceAudio(second.id);
  assert.equal(f.context.referenceAudioId, first.id); await f.done();
  assert.equal(f.context.referenceAudioId, second.id); assert.deepEqual(f.calls, ['voice.select']);
  const denied = fixture(true); denied.entry.selectReferenceAudio(second.id); await denied.done();
  assert.equal(denied.context.referenceAudioId, first.id); assert.equal(denied.errors.length, 1);
});

test('重新读取状态恢复保存的选择，读取失败或卸载保持原选择', async () => {
  const f = fixture(); await f.entry.syncState(); assert.equal(f.context.referenceAudioId, second.id);
  const denied = fixture(true); await assert.rejects(denied.entry.syncState()); assert.equal(denied.context.referenceAudioId, first.id);
  const unmounted = fixture(false, false); await unmounted.entry.syncState(); assert.equal(unmounted.context.referenceAudioId, first.id);
});

const voiceCompiled = ts.transpileModule(functionSource('src/components/reference/ReferenceVoicePanel.tsx', 'ReferenceVoicePanel'), { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
function editor(name: string, saved: boolean, busy = false) {
  const calls: unknown[] = [], closed: unknown[] = []; let hook = 0;
  const values = ['guided', '', '', first.id, name];
  const context: any = { React: { createElement }, RECORDING_SCRIPT: '参考朗读', AUDITION_SCRIPT: '试听', useEffect() {},
    useState(initial: unknown) { const index = hook++; return [values[index] ?? initial, (value: unknown) => { if (index === 3) closed.push(value); }]; },
    Button: 'button', Mic: 'i', Square: 'i', AudioLines: 'i', Trash2: 'i',
  };
  const render = vm.runInNewContext(voiceCompiled + '; ReferenceVoicePanel', context);
  const tree = render({ nativeAudio: true, busy, recording: false, recordingMs: 0, enrolled: false, canUseVoice: true,
    recordingAsset: first, recordingAssets: [first], onRecord() {}, onEnroll() {}, onPreview() {}, onRemoveSource() {},
    onRenameRecording: async (asset: ReferenceVideoAsset, value: string) => { calls.push({ id: asset.id, name: value }); return saved; },
  });
  const nodes: ReactElement<any>[] = [];
  function walk(value: any) { if (Array.isArray(value)) return value.forEach(walk); if (!value?.props) return; nodes.push(value); walk(value.props.children); }
  walk(tree);
  return { calls, closed, input: nodes.find(node => node.props['aria-label'] === '音色名称')!, submit: () => nodes.find(node => node.type === 'form')!.props.onSubmit({ preventDefault() {} }) };
}

test('命名编辑器成功才收起，失败保留输入，空白和忙碌时不提交', async () => {
  for (const saved of [true, false]) {
    const f = editor('新名称', saved); assert.equal(f.input.props.maxLength, 80); f.submit(); await Promise.resolve();
    assert.deepEqual(f.calls, [{ id: first.id, name: '新名称' }]); assert.deepEqual(f.closed, saved ? [''] : []);
  }
  for (const [name, busy] of [['  ', false], ['新名称', true]] as const) { const f = editor(name, true, busy); f.submit(); await Promise.resolve(); assert.equal(f.calls.length, 0); }
});
