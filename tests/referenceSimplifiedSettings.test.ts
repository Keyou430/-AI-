import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getReferenceVideoCapabilities } from '../electron/shared/referenceVideoCapabilities';
import { createSingleVideoPlan } from '../electron/services/referenceSingleVideoWorkflow';
import { validateNativeSubtitleKeywords } from '../electron/services/referenceNativeSubtitles';
const asset = (id: string, mimeType = 'image/png') => ({ id, path: 'D:/isolated/' + id, mimeType, sha256: 'a'.repeat(64) });
const plan = (settings: Record<string, unknown> = {}, text = '这是本人的口播台词。', model = 'happywan') => createSingleVideoPlan({
  id: 'simplified-plan', sourceShots: [{ text }], settings, bindings: { videoProtocol: 'dashscope-happywan', videoModel: model },
  portraits: [asset('portrait')], backgrounds: [], referenceVideos: [], referenceAudio: asset('voice', 'audio/mpeg'),
});
test('原生新计划默认智能时长，估算过长和手动较短只作风险提醒', () => {
  assert.equal(plan().settings.durationMode, 'auto');
  assert.equal(plan().settings.durationSec, -1);
  const long = '这是本人要表达的完整台词。'.repeat(60);
  assert.equal(plan({}, long).settings.durationSec, -1);
  const manual = plan({ durationMode: 'manual', durationSec: 2 }, long);
  assert.equal(manual.settings.durationSec, 2);
  assert.equal(manual.segments[0].text, long);
  for (const durationSec of [0, 1, 46, 2.5, NaN]) assert.throws(() => plan({ durationMode: 'manual', durationSec }));
});
test('字幕可关闭，关闭后忽略重点词，开启时取消12项20字人为限制', () => {
  const disabled = plan({ subtitles: false, subtitleKeywords: ['不属于台词的词'] });
  assert.equal(disabled.settings.subtitles, false);
  assert.deepEqual(disabled.nativeSubtitleKeywords, []);
  assert.equal(disabled.prompt?.includes('不属于台词的词'), false);
  assert.equal(disabled.prompt?.includes('字幕重点词'), false);
  const words = Array.from({ length: 15 }, (_, index) => '关键词' + index);
  assert.deepEqual(validateNativeSubtitleKeywords(words), words);
  const longWord = '一个长度超过二十个中文字符但仍可作为字幕重点的完整短语';
  assert.deepEqual(validateNativeSubtitleKeywords([longWord, longWord]), [longWord]);
  assert.throws(() => validateNativeSubtitleKeywords(['非法' + String.fromCharCode(0) + '字符']));
  assert.throws(() => validateNativeSubtitleKeywords(['a'.repeat(25001)]));
});
test('原生参数保留1080P与更多画幅，4K严格绑定官方模型', () => {
  assert.equal(plan({ resolution: '1080P', aspectRatio: '1:1' }).settings.resolution, '1080P');
  assert.equal(getReferenceVideoCapabilities('happywan').resolutions.includes('4K'), false);
  assert.throws(() => plan({ resolution: '4K' }));
  for (const model of ['happywan-prime', 'happywan-prime-us']) {
    assert.equal(plan({ resolution: '4K', aspectRatio: 'UHD' }, undefined, model).settings.aspectRatio, 'UHD');
    assert.equal(getReferenceVideoCapabilities(model, '4K').aspectRatios.includes('DCI'), true);
  }
  assert.throws(() => plan({ resolution: '1080P', aspectRatio: 'UHD' }));
  assert.throws(() => plan({ resolution: 'unknown' }));
});
