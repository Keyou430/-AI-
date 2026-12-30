import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { test } from 'node:test';
import { estimateReferenceNarrationTiming } from '../electron/shared/referenceNarrationTiming';

// 直接执行页面实际处理函数，隔离React渲染和网络，验证异步顺序而非只匹配源码文字。
const source = fs.readFileSync('src/views/ReferenceVideoView.tsx', 'utf8');
const tree = ts.createSourceFile('ReferenceVideoView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function functionSource(name: string) {
  let found: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node) { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; ts.forEachChild(node, visit); }
  visit(tree);
  assert.ok(found, name);
  return found.getText(tree).replace(/^export /, '');
}
const compiled = ts.transpileModule([functionSource('run'), functionSource('parseNativeSubtitleKeywords'), functionSource('generateComplete')].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function fixture(options: { source?: 'history' | 'text'; confirm?: boolean; existing?: boolean; failSave?: boolean; locked?: boolean } = {}) {
  const calls: Array<{ op: string; input: any }> = [], events: string[] = [], errors: string[] = [], confirmations: string[] = [], notices: string[] = [];
  const pending: Promise<unknown>[] = [];
  const existing = { id: 'project-1', title: '原项目', scriptId: 'script-1', dialogueText: '原台词。', shots: [] };
  const context: any = {
    source: options.source || 'text', project: options.existing ? existing : null, dialogueProjectId: options.existing ? existing.id : null,
    dialogueLocked: options.locked || false, inFlight: options.locked || false, generatedReady: false, dialogueDraft: '修改后的完整台词。', dialogueDirty: true, pastedText: '新粘贴的完整台词。', pastedTitle: '新任务',
    settings: { aspectRatio: '9:16', resolution: '720P', subtitles: true, durationMode: 'auto', durationSec: -1 },
    subtitleKeywordsText: '', selectedHistoryId: 'script-1', selectedHistory: { id: 'script-1', scriptId: 'script-1', title: '历史脚本' }, selectedSnapshotId: 'snapshot-1',
    referenceAudio: { id: 'voice-1', name: '本人声音.mp3' }, assets: [{ id: 'portrait-1', role: 'portrait', status: 'uploaded' }],
    referenceVideoSupported: true, videoRiskRequired: true, narrationTiming: estimateReferenceNarrationTiming('原台词。', 'normal'),
    busyRef: { current: false }, mounted: { current: true }, previewTask: { current: '' }, estimateReferenceNarrationTiming,
    setBusy() {}, setError(message: string) { if (message) errors.push(message); }, setNotice(message: string) { notices.push(message); }, notifyError() {},
    reportReferenceFailure: async (_label: string, error: Error) => error.message,
    setProject(value: any) { context.project = typeof value === 'function' ? value(context.project) : value; },
    setDialogueProjectId(value: string) { context.dialogueProjectId = value; }, setDialogueDraft(value: string) { context.dialogueDraft = value; }, setPreviewUrl() {}, setTab() {},
    window: { confirm(message: string) { events.push('confirm'); confirmations.push(message); return options.confirm !== false; } },
    callReferenceVideo: async (op: string, input: any) => {
      calls.push({ op, input: structuredClone(input) }); events.push(op);
      if (op === 'project.create') return { project: { ...existing, dialogueText: undefined, shots: [{ id: 'shot-1', dialogue: input.source === 'history' ? '历史脚本完整台词。' : input.content }] } };
      if (op === 'project.dialogue.update') { if (options.failSave) throw Error('保存失败'); return { project: { ...existing, dialogueText: input.dialogueText } }; }
      if (op === 'project.plan') return { plan: { id: 'plan-1', maxPaidOperations: 1, settings: input.settings, warnings: [] } };
      if (op === 'project.start') return { project: { ...existing, task: { id: 'task-1', mode: 'single-pass' } } };
      throw Error('unexpected ' + op);
    },
  };
  const entry = vm.runInNewContext(compiled + '; ({ run, generateComplete })', context);
  context.run = (label: string, action: () => Promise<void>) => { const result = entry.run(label, action); pending.push(result); return result; };
  return { context, calls, events, errors, confirmations, notices, invoke: () => entry.generateComplete(), done: () => Promise.all(pending) };
}
test('直接粘贴后生成自动创建草稿，只确认一次且只提交一次收费任务', async () => {
  const f = fixture(); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.calls.filter(c => c.op === 'project.start').length, 1);
  for (const text of ['1 次视频生成', '可能收费', '服务商', '人物', '声音', '口型', '字幕', '不保证完全准确']) assert.ok(f.confirmations[0].includes(text), text);
  assert.ok(f.confirmations[0].length <= 100);
  assert.doesNotMatch(f.confirmations[0], /同意肖像|同意音色|台词|画幅|时长估算/);
  assert.equal(f.calls.find(c => c.op === 'project.create')?.input.content, '新粘贴的完整台词。');
  assert.ok(f.events.indexOf('project.create') < f.events.indexOf('project.plan'));
  assert.ok(f.events.indexOf('project.plan') < f.events.indexOf('project.start'));
});
test('取消确认不启动任务、不产生收费请求', async () => {
  const f = fixture({ confirm: false }); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.calls.some(c => c.op === 'project.start'), false);
});
test('已有项目静默保存失败时不规划和启动收费任务，草稿不被覆盖', async () => {
  const f = fixture({ existing: true, failSave: true }); f.invoke(); await f.done();
  assert.ok(f.errors.some(error => error.includes('保存失败')));
  assert.deepEqual(f.calls.map(c => c.op), ['project.dialogue.update']);
  assert.equal(f.context.dialogueDraft, '修改后的完整台词。');
});
test('历史脚本与快照无需手动保存前置步骤，可直接载入并生成', async () => {
  const f = fixture({ source: 'history' }); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.equal(f.calls.find(c => c.op === 'project.create')?.input.snapshotId, 'snapshot-1');
  assert.equal(f.calls.filter(c => c.op === 'project.start').length, 1);
  assert.equal(f.confirmations.length, 1);
});
test('双击沿用页面真实同步门闩，不重复创建或付费提交', async () => {
  const f = fixture(); f.invoke(); f.invoke(); await f.done();
  assert.deepEqual(f.errors, []);
  assert.equal(f.confirmations.length, 1);
  assert.equal(f.calls.filter(c => c.op === 'project.create').length, 1);
  assert.equal(f.calls.filter(c => c.op === 'project.start').length, 1);
});
test('已提交任务禁止以生成入口重新创建收费任务', async () => {
  const f = fixture({ existing: true, locked: true }); f.invoke(); await f.done();
  assert.equal(f.calls.length, 0);
  assert.equal(f.confirmations.length, 0);
  assert.ok(f.notices.some(notice => notice.includes('当前任务已提交，请新建任务后再生成')));
});
