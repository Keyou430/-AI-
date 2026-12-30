import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUserPrompt } from '../src/lib/promptBuilder';
import type { BuildPromptInput } from '../src/lib/promptBuilder';

const truckBusiness = '我司专注新能源货车销售，代理长安跨越、鑫源、奇瑞商用车、福田，适配城配、物流运输。';
const baseInput: BuildPromptInput = {
  videoInfo: {
    platform: 'douyin', extractedUrl: 'manual-input', title: '广东货运司机为什么选我们家租车',
    author: '人工输入', durationSec: 30, transcript: '广东这么多家租赁公司，为什么货运司机选择我们家租车？',
    visualSummary: '展示新能源货车', suggestedCameraWork: '',
  },
  editedTranscript: '广东这么多家租赁公司，为什么货运司机选择我们家租车？',
  editedVisualSummary: '展示新能源货车', targetDurationSec: 30, userCameraWork: '',
  companyBusinessProfile: '', keywords: [{ id: 'brand-truck', text: '吉利远程新能源货车', category: 'brand' }],
  knowledgeDocs: [{ id: 'truck-doc', name: '知识库.txt', enabled: true, fullContent: truckBusiness,
    contentSnippet: truckBusiness, sizeBytes: Buffer.byteLength(truckBusiness), uploadedAt: '' }],
};

for (const profile of ['', '  \n\t']) {
  test('视频二创在业务简介为空或空白时仅使用实际业务资料：' + JSON.stringify(profile), () => {
    const prompt = buildUserPrompt({ ...baseInput, companyBusinessProfile: profile });
    assert.match(prompt, /本公司主营业务概述：未配置/);
    assert.match(prompt, /吉利远程新能源货车/);
    assert.match(prompt, /我司专注新能源货车销售/);
    assert.doesNotMatch(prompt, /冷萃|咖啡液|冲调饮品/);
  });
}

test('业务资料全部缺失时不补入任何演示行业', () => {
  const prompt = buildUserPrompt({ ...baseInput, keywords: [], knowledgeDocs: [] });
  assert.match(prompt, /本公司主营业务概述：未配置/);
  assert.doesNotMatch(prompt, /冷萃|咖啡液|冲调饮品/);
});

test('图文来源的业务简介缺失时也不补入演示行业', () => {
  const prompt = buildUserPrompt({ ...baseInput, videoInfo: { ...baseInput.videoInfo, contentKind: 'image-text' } });
  assert.match(prompt, /本公司主营业务概述：未配置/);
  assert.doesNotMatch(prompt, /冷萃|咖啡液|冲调饮品/);
});

test('明确配置的新能源货车业务保持生效', () => {
  const prompt = buildUserPrompt({ ...baseInput, companyBusinessProfile: truckBusiness });
  assert.ok(prompt.includes('本公司主营业务概述：' + truckBusiness));
  assert.doesNotMatch(prompt, /冷萃|咖啡液|冲调饮品/);
});

test('明确配置咖啡业务时保留用户真实业务，不做词语屏蔽', () => {
  const profile = '精品冷萃咖啡液与办公室便携冲调饮品';
  const prompt = buildUserPrompt({ ...baseInput, companyBusinessProfile: profile, keywords: [], knowledgeDocs: [] });
  assert.ok(prompt.includes('本公司主营业务概述：' + profile));
});
