import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path: string) => fs.readFileSync(path, 'utf8');
const view = read('src/views/ReferenceVideoView.tsx');
const assets = read('src/components/reference/ReferenceAssetsPanel.tsx');
const voice = read('src/components/reference/ReferenceVoicePanel.tsx');
const voiceImport = read('src/components/reference/ReferenceVoiceImport.tsx');

test('本人出镜 UI 不把旧同意状态当成前端授权门槛', () => {
  assert.doesNotMatch(assets, /本人素材使用同意|撤回肖像使用|同意肖像使用/);
  assert.doesNotMatch(view, /hasConsent|updateConsent|consent\.voice/);
  assert.match(assets, /仅在提交生成时按需发送给所选服务商/);
});

test('粘贴台词无需先手动保存，已有任务内容保持只读', () => {
  assert.match(view, /dialogueDraft/);
  const generateButton = view.split('一键生成完整视频')[0].split('<Button').at(-1)!;
  assert.doesNotMatch(generateButton, /dialogueDirty/);
  assert.match(view, /dialogueLocked/);
  assert.match(view, /project\.create/);
  assert.match(view, /costConfirmed:\s*true/);
});

test('时长估算只是提示，智能时长与 2–45 秒手动值均可选', () => {
  assert.match(view, /durationMode:\s*'auto'/);
  assert.match(view, /durationSec:\s*-1/);
  assert.doesNotMatch(view, /Boolean\(narrationDurationError\)/);
  assert.doesNotMatch(view, /disabled=\{!dialogueLocked && seconds<narrationTiming/);
});

test('字幕可关闭，关闭时不提交重点词且不限制关键词数量或单词长度', () => {
  assert.match(view, /字幕开关/);
  assert.match(view, /settings\.subtitles === false \? \[\] : parseNativeSubtitleKeywords/);
  assert.doesNotMatch(view, /最多12项|每个关键词需为1～20字/);
  assert.doesNotMatch(view, /if \(keywords\.length > 12\)/);
});

test('参考音频允许 WAV 与 MP3，录样可预览及删除', () => {
  assert.match(view, /audio\/mp3/);
  assert.match(view, /audio\/mpeg/);
  assert.match(voice, /props\.recordingAssets/);
  assert.ok(voiceImport.includes('WAV / MP3') || voiceImport.includes('MP3 / WAV'));
});

test('生成前只有一次费用与效果确认，确认后仅提交一次', () => {
  assert.match(view, /window\.confirm\(message\)/);
  assert.match(view, /costConfirmed:\s*true/);
  assert.doesNotMatch(view, /if \(!confirmCost\(action/);
});

// 模型能力选项须由主控新增的共享能力模块提供，UI 不静默降级不支持的参数。
test('画幅和分辨率选项使用模型能力列表', () => {
  assert.match(view, /getReferenceVideoCapabilities/);
  assert.match(view, /capabilities\.aspectRatios/);
  assert.match(view, /capabilities\.resolutions/);
});
