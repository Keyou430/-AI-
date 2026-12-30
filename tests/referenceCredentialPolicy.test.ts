import assert from 'node:assert/strict';
import test from 'node:test';
import { REFERENCE_DEFAULTS, prepareReference, publicReference, referenceKey } from '../electron/services/referenceProviderConfig';
import type { ReferenceProtocol, ReferenceSettingsInput } from '../electron/services/referenceProviderTypes';

const secret = 'fixture-reference-policy-key';
const common = 'https://dashscope.aliyuncs.com';
const workspace = 'https://llm-fixture.cn-beijing.maas.aliyuncs.com';
function settings(source = common, target = source, protocol: ReferenceProtocol = 'dashscope-happywan'): ReferenceSettingsInput {
  return {
    voice: { ...REFERENCE_DEFAULTS.voice, endpoint: source, credentialSource: 'own', apiKey: secret },
    frame: { ...REFERENCE_DEFAULTS.frame, endpoint: source, credentialSource: 'voice' },
    video: { ...REFERENCE_DEFAULTS.video, endpoint: target, protocol, credentialSource: 'voice' },
  };
}

test('三项地址默认留空，保留 HappyWan 及已有独立地址配置', () => {
  assert.equal(REFERENCE_DEFAULTS.voice.endpoint, '');
  assert.equal(REFERENCE_DEFAULTS.frame.endpoint, '');
  assert.equal(REFERENCE_DEFAULTS.video.protocol, 'dashscope-happywan');
  assert.equal(REFERENCE_DEFAULTS.video.model, 'happywan');
  assert.equal(REFERENCE_DEFAULTS.video.endpoint, '');
});
for (const [host, region] of [
  ['dashscope.aliyuncs.com', 'cn-beijing'], ['dashscope-intl.aliyuncs.com', 'ap-southeast-1'],
  ['dashscope-us.aliyuncs.com', 'us-east-1'], ['dashscope-hk.aliyuncs.com', 'cn-hongkong'],
]) {
  const shared = 'https://' + host;
  const dedicated = 'https://llm-fixture.' + region + '.maas.aliyuncs.com';
  for (const [source, target] of [[shared, dedicated], [dedicated, shared]]) {
    test('百炼同地域不同域名仍拒绝隐式复用：' + source, () => {
      assert.throws(() => referenceKey('video', settings(source, target), {}), /不同域名不能复用密钥/);
    });
  }
}
test('同源自定义服务仍可复用，不受品牌限制', () => {
  assert.equal(referenceKey('video', settings('https://custom.example/v1', 'https://custom.example/other', 'reference-v1'), {}), secret);
});
test('四种原生协议及大模型和图像密钥均执行同源策略', () => {
  const r = settings();
  r.voice = { ...r.voice, endpoint: common, credentialSource: 'llm', apiKey: undefined };
  r.frame = { ...r.frame, endpoint: common + '/api/v1', credentialSource: 'image' };
  const base = { llmBaseUrl: common + '/compatible-mode/v1', llmApiKey: secret, imageEndpoint: common, imageApiKey: secret };
  assert.equal(referenceKey('voice', r, base), secret);
  assert.equal(referenceKey('frame', r, base), secret);
  r.voice.endpoint = workspace;
  assert.throws(() => referenceKey('voice', r, base), /不同域名不能复用密钥/);
  r.frame.endpoint = workspace;
  assert.throws(() => referenceKey('frame', r, base), /不同域名不能复用密钥/);
  for (const protocol of ['dashscope-happywan', 'dashscope-wan-s2v'] as const) {
    assert.equal(referenceKey('video', settings(common, common + '/api/v1', protocol), {}), secret);
    assert.throws(() => referenceKey('video', settings(common, workspace, protocol), {}), /不同域名不能复用密钥/);
  }
});
for (const [source, target] of [
  ['https://other.example', common], [common, 'https://other.example'],
  [common, 'https://dashscope.aliyuncs.com.attacker.example'],
  [common, 'https://llm-fixture.cn-beijing.maas.aliyuncs.com.attacker.example'],
  [common, 'https://extra.llm-fixture.cn-beijing.maas.aliyuncs.com'],
  [common, 'https://llm-fixture.ap-southeast-1.maas.aliyuncs.com'],
  [common, 'https://dashscope-intl.aliyuncs.com'],
  [workspace, 'https://llm-another.cn-beijing.maas.aliyuncs.com'],
  [common, 'https://trial.cn-beijing.maas.aliyuncs.com'],
  [common, 'https://token-plan.cn-beijing.maas.aliyuncs.com'],
  ['https://coding.dashscope.aliyuncs.com/v1', workspace],
  [common, 'https://llm-fixture.cn-beijing.maas.aliyuncs.com:8443'],
  [common, 'http://llm-fixture.cn-beijing.maas.aliyuncs.com'],
  [common, 'https://user:pass@llm-fixture.cn-beijing.maas.aliyuncs.com'],
  [common, workspace + '?redirect=other'], [common, workspace + '#fragment'],
  [common, 'not-a-url'], ['', workspace],
]) {
  test('拒绝隐式复用到不可信地址、其他地域或业务空间：' + source + ' -> ' + target, () => {
    assert.throws(() => referenceKey('video', settings(source, target), {}));
  });
}
test('reference-v1 不获得百炼跨域特权', () => {
  assert.throws(() => referenceKey('video', settings(common, workspace, 'reference-v1'), {}));
});
test('显式本项密钥不受其他来源地址影响，能够保存', () => {
  const r = settings(common, 'https://custom.example', 'reference-v1');
  r.video = { ...r.video, credentialSource: 'own', apiKey: secret };
  assert.equal(referenceKey('video', r, {}), secret);
  const prepared = prepareReference(r, undefined, {});
  assert.equal(prepared.video.credentialSource, 'own');
  assert.equal(prepared.video.apiKey, secret);
});
test('显式跨域独立密钥能保存，公开配置不回显任何密钥', () => {
  const input = settings(common, workspace);
  input.video = { ...input.video, credentialSource: 'own', apiKey: secret };
  const r = prepareReference(input, undefined, {});
  const view = publicReference(r, {});
  assert.equal(view.video.keyConfigured, true);
  assert.equal(JSON.stringify(view).includes(secret), false);
  assert.equal(r.video.endpoint, workspace);
});
test('已保存独立密钥不能随地址变化静默迁移', () => {
  const old = settings();
  const next = settings();
  next.voice = { ...next.voice, endpoint: workspace, apiKey: '' };
  assert.throws(() => prepareReference(next, old, {}), /重新输入密钥/);
});
test('无目标地址或来源无密钥时仍保持未配置', () => {
  const r = settings(); r.video.endpoint = '';
  assert.equal(referenceKey('video', r, {}), '');
  r.video.endpoint = common; r.voice.apiKey = '';
  assert.equal(referenceKey('video', r, {}), '');
});
