import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
import { reportReferenceFailure, reportReferenceMediaFailure } from '../src/services/referenceDiagnostics';

const diagnosticId = '7ad31ada-9c52-4ef8-81eb-5c9006b212e6';
function runtime(t: TestContext, report: (payload: any) => Promise<unknown>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { reportRuntimeError: report } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window'); });
}

test('已记录的后端错误复用诊断编号，不重复上报', async t => {
  let calls = 0; runtime(t, async () => { calls++; return { success: true }; });
  const error = Object.assign(new Error('模型请求失败'), { operationId: diagnosticId });
  assert.equal(await reportReferenceFailure('voice.enroll', error), '模型请求失败（诊断编号：' + diagnosticId + '）');
  assert.equal(calls, 0);
});

test('麦克风异常只上报名称和堆栈位置行，不上报用户内容', async t => {
  const payloads: any[] = []; runtime(t, async payload => { payloads.push(payload); return { success: true, operationId: diagnosticId }; });
  const secret = 'private-script-audio-url-token';
  const error = Object.assign(new Error(secret), { name: 'NotAllowedError', stack: ['NotAllowedError: ' + secret, '    at startRecording (file:///runtime/recording.js:8:10)', 'request body: ' + secret].join(String.fromCharCode(10)) });
  const result = await reportReferenceFailure('recording.start', error);
  assert.ok(result.includes(diagnosticId)); assert.equal(payloads.length, 1);
  assert.equal(payloads[0].name, 'NotAllowedError'); assert.equal(payloads[0].referenceOperation, 'recording.start');
  assert.equal(JSON.stringify(payloads).includes(secret), false); assert.equal('message' in payloads[0], false);
  assert.equal(payloads[0].stack, '    at startRecording (file:///runtime/recording.js:8:10)');
});

test('非法后端编号不能跳过日志，也不显示为诊断编号', async t => {
  let calls = 0; runtime(t, async () => { calls++; return { success: true, operationId: diagnosticId }; });
  const result = await reportReferenceFailure('shot.frame', Object.assign(new Error('请求失败'), { operationId: 'private-key-invalid-id' }));
  assert.equal(calls, 1); assert.ok(result.includes(diagnosticId)); assert.equal(result.includes('private-key-invalid-id'), false);
});

test('上报失败不覆盖原错误，无原消息时使用安全回退提示', async t => {
  runtime(t, async () => { throw new Error('logging-failed-private-body'); });
  assert.equal(await reportReferenceFailure('assets.record', new Error('未录到声音')), '未录到声音');
  assert.equal(await reportReferenceFailure('assets.record', undefined, '录音失败'), '录音失败');
});

test('媒体报错保留媒体种类与错误码，但不收集媒体地址', async t => {
  const payloads: any[] = []; runtime(t, async payload => { payloads.push(payload); return { success: true, operationId: diagnosticId }; });
  for (const kind of ['audio', 'video', 'image'] as const) {
    assert.ok((await reportReferenceMediaFailure(kind, kind === 'image' ? undefined : 4)).includes(diagnosticId));
  }
  assert.deepEqual(payloads.map(payload => payload.referenceOperation), ['preview.audio', 'preview.video', 'preview.image']);
  assert.equal(payloads[0].mediaErrorCode, 4); assert.equal(payloads[1].mediaErrorCode, 4);
  assert.ok(payloads.every(payload => !('src' in payload) && !('url' in payload) && !('message' in payload)));
});

test('全部本人出镜播放器和参考图均接入加载失败日志', async () => {
  let count = 0;
  for (const file of ['src/views/ReferenceVideoView.tsx', 'src/components/reference/ReferenceVoicePanel.tsx', 'src/components/reference/ReferenceShotCard.tsx', 'src/components/reference/ReferenceFields.tsx']) {
    const source = ts.createSourceFile(file, await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ['audio', 'video', 'img'].includes(node.tagName.getText(source))) {
        count++;
        const handler = node.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'onError');
        assert.ok(handler?.getText(source).includes('reportReferenceMediaFailure'), file + ': ' + node.tagName.getText(source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // 任务区按需求移除逐镜播放器，所有剩余媒体仍须逐一检查错误处理器。
  assert.equal(count, 7);
});
