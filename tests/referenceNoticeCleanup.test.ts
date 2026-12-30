import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReferenceVideoReferences } from '../src/components/reference/ReferenceVideoReferences';
import { ReferenceVoicePanel } from '../src/components/reference/ReferenceVoicePanel';
import { ReferenceProjectTimeline } from '../src/components/reference/ReferenceProjectTimeline';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const view = read('src/views/ReferenceVideoView.tsx');

test('本人出镜页面不再展示模型信息、后端警告和重复技术说明', () => {
  assert.doesNotMatch(view, /新任务模型：|modelInfo|setWarnings|warnings[.]map/);
  assert.doesNotMatch(view, /不伪造SRT|原生字幕由视频模型|reference-speech-rate-help|鉴权服务器/);
  assert.doesNotMatch(view, /语速仅通过独立表演指令引导|只提交一次HappyWan视频生成|这里只保留一个播放器|整片下载后即可预览和保存|历史任务只预览首个已有视频/);
  assert.doesNotMatch(read('electron/services/referenceModelRuntime.ts'), /HappyWan reference_audio only preserves/);
});

test('删除提示不移除费用确认、风险授权、模型能力和参考视频校验', () => {
  for (const required of ['window.confirm(message)', 'costConfirmed: true', 'riskConfirmed: true', 'getReferenceVideoCapabilities', 'referenceCount && !referenceVideoSupported']) {
    assert.ok(view.includes(required), required);
  }
  assert.match(read('src/components/reference/ReferenceAssetsPanel.tsx'), /仅在提交生成时按需发送给所选服务商/);
  assert.ok(read('src/components/reference/ReferenceVoicePanel.tsx').includes('props.onRemoveSource?.(asset)'));
  assert.match(read('electron/services/referenceModelRuntime.ts'), /REFERENCE_AUDIO_RISK_CONFIRMATION_REQUIRED/);
});

test('参考视频保留上传限制和素材授权，不展示编码或协议说明', () => {
  const markup = renderToStaticMarkup(createElement(ReferenceVideoReferences, {
    assets: [], disabled: false, onImport() {}, onRemove() {}, onPreview() {},
  }));
  assert.doesNotMatch(markup, /H[.]264|30 fps|HappyWan|鉴权服务器|视频协议|严格对口型/);
  assert.match(markup, /MP4、MOV/);
  assert.match(markup, /最多 10 段/);
  assert.match(markup, /单段 2～45 秒/);
  assert.match(markup, /单个原文件和处理后文件均不超过 200 MiB/);
  assert.doesNotMatch(markup, /合计不超过 200/);
  assert.match(markup, /仅添加有权使用的素材/);
  assert.match(markup, /添加参考视频/);
});

test('声音设置保留录音指导，不展示 TTS 和音色登记技术说明', () => {
  const markup = renderToStaticMarkup(createElement(ReferenceVoicePanel, {
    nativeAudio: true, busy: false, recording: false, recordingMs: 0,
    enrolled: false, canUseVoice: true, onRecord() {}, onEnroll() {}, onPreview() {},
  }));
  assert.doesNotMatch(markup, /TTS|整片原生口播|不强制转写/);
  assert.match(markup, /保持环境安静/);
  assert.match(markup, /麦克风录样/);
});

test('任务进度不再重复说明字幕实现方式', () => {
  const markup = renderToStaticMarkup(createElement(ReferenceProjectTimeline, {}));
  assert.match(markup, /整片任务进度/);
  assert.match(markup, /尚未开始/);
  assert.doesNotMatch(markup, /原生字幕|并非本地烧录/);
});
