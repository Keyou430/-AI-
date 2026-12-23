import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as config from '../electron/services/referenceProviderConfig';
import type { ReferenceSettingsInput } from '../electron/services/referenceProviderTypes';
import { createReferenceDesktopBridge, type ReferenceDesktopBridgeDeps } from '../electron/services/referenceDesktopBridge';
import { RemoteAuthService } from '../electron/services/remoteAuthService';

const endpoint = '';
const ready = { providers: { cosyvoice: true, wan: true }, frameGeneration: true, mediaHost: true };

test('三项默认地址全部留空，HappyWan 模型和协议保留', () => {
  assert.equal(config.REFERENCE_DEFAULTS.voice.endpoint, endpoint);
  assert.equal(config.REFERENCE_DEFAULTS.frame.endpoint, endpoint);
  assert.equal(config.REFERENCE_DEFAULTS.video.endpoint, '');
  assert.equal(config.REFERENCE_DEFAULTS.video.protocol, 'dashscope-happywan');
  assert.equal(config.REFERENCE_DEFAULTS.video.model, 'happywan');
});

test('新表单不预填地址且不共享可变默认对象，不回填任何密钥', () => {
  const input = config.referenceSettingsForEditing();
  assert.equal(input.voice.endpoint, endpoint);
  assert.equal(input.frame.endpoint, endpoint);
  assert.equal(input.video.endpoint, '');
  assert.equal(input.voice.apiKey, '');
  input.voice.endpoint = 'https://custom.example';
  assert.equal(config.REFERENCE_DEFAULTS.voice.endpoint, endpoint);
});

test('旧配置包括空白地址均原样保留，不自动补地址或回显密钥', () => {
  const old = structuredClone(config.REFERENCE_DEFAULTS);
  old.voice.endpoint = ''; old.frame.endpoint = '   ';
  old.voice.model = 'custom-voice'; old.frame.credentialSource = 'own';
  old.voice.apiKey = 'fixture-old-secret';
  const before = structuredClone(old);
  const input = config.referenceSettingsForEditing(old);
  assert.equal(input.voice.endpoint, endpoint);
  assert.equal(input.frame.endpoint, '   ');
  assert.equal(input.voice.model, 'custom-voice');
  assert.equal(input.frame.credentialSource, 'own');
  assert.equal(input.voice.apiKey, '');
  assert.deepEqual(old, before);
});

test('已有自定义域名和路径原样保留，HappyWan 专属地址不被覆盖', () => {
  const old = structuredClone(config.REFERENCE_DEFAULTS);
  old.voice.endpoint = 'https://voice.example/proxy';
  old.frame.endpoint = 'https://frame.example/api/v1/';
  old.video.endpoint = 'https://workspace.cn-beijing.maas.aliyuncs.com';
  const input = config.referenceSettingsForEditing(old);
  for (const role of config.REFERENCE_ROLES) assert.equal(input[role].endpoint, old[role].endpoint);
});

test('自定义 reference-v1 的空地址不自动填成百炼', () => {
  const custom = Object.fromEntries(config.REFERENCE_ROLES.map(role => [role, { ...config.REFERENCE_DEFAULTS[role], protocol: 'reference-v1', endpoint: '' }])) as ReferenceSettingsInput;
  for (const item of Object.values(config.referenceSettingsForEditing(custom))) assert.equal(item.endpoint, '');
});

test('地址留空不放松密钥绑定：不同域名仍拒绝复用或沿用旧密钥', () => {
  const input = config.referenceSettingsForEditing();
  input.voice.endpoint = 'https://voice.example';
  input.voice.apiKey = 'fixture-secret';
  input.video.endpoint = 'https://workspace.cn-beijing.maas.aliyuncs.com';
  assert.throws(() => config.referenceKey('video', input, {}), /不同域名/);
  const old = structuredClone(input); old.voice.endpoint = '';
  const next = structuredClone(input); next.voice.apiKey = '';
  assert.throws(() => config.prepareReference(next, old, {}), /重新输入密钥/);
});

async function withBridge(cloud: ReferenceDesktopBridgeDeps['cloud'], verify: (state: any, calls: string[]) => void) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-readiness3-'));
  const calls: string[] = [];
  try {
    const bridge = createReferenceDesktopBridge({ root: directory, listHistory: async () => [], getHistory: async () => undefined, exportVideo: async () => { throw Error('Unexpected export'); },
      ...(cloud ? { cloud: async (owner, request) => { calls.push(String(request.op)); return cloud(owner, request); } } : {}),
    });
    const response = await bridge.run('fixture-owner', { op: 'state' });
    assert.equal(response.success, true, response.error);
    verify(response.data, calls);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

test('服务端 404 不再被吞成模型未配置，检查失败后不重复请求同意接口', () => withBridge(async () => { throw Error('本人出镜服务入口 /api/reference-video 返回 404'); }, (state, calls) => {
  assert.equal(state.configured, false);
  assert.match(state.serviceError, /reference-video.*404/);
  assert.deepEqual(state.configurationIssues, []);
  assert.deepEqual(calls, ['capabilities']);
}));

test('网络或握手失败保持不可生成，不猜测为某个模型缺失', () => withBridge(async () => { throw Error('网络超时'); }, state => {
  assert.equal(state.configured, false);
  assert.equal(state.serviceError, '网络超时');
  assert.deepEqual(state.configurationIssues, []);
}));

test('仅素材托管缺失时明确提示管理员配置 REFERENCE_MEDIA_ORIGIN', () => withBridge(async (_owner, request) => request.op === 'capabilities' ? { ...ready, mediaHost: false } : {}, state => {
  assert.equal(state.configured, false);
  assert.equal(state.serviceError, undefined);
  assert.equal(state.configurationIssues.length, 1);
  assert.match(state.configurationIssues[0], /REFERENCE_MEDIA_ORIGIN/);
  assert.doesNotMatch(state.configurationIssues[0], /大模型设置/);
}));

test('逐项列出缺失的音色、分镜和视频配置，不误报素材托管', () => withBridge(async (_owner, request) => request.op === 'capabilities' ? { ...ready, providers: { cosyvoice: false, wan: false }, frameGeneration: false } : {}, state => {
  assert.equal(state.configured, false);
  assert.equal(state.configurationIssues.length, 3);
  assert.match(state.configurationIssues.join('；'), /本人音色与口播/);
  assert.match(state.configurationIssues.join('；'), /分镜确认图/);
  assert.match(state.configurationIssues.join('；'), /对口型视频/);
  assert.doesNotMatch(state.configurationIssues.join('；'), /REFERENCE_MEDIA_ORIGIN/);
}));

test('全部就绪才标记可生成，状态响应不包含误导性缺项', () => withBridge(async (_owner, request) => request.op === 'capabilities' ? ready : {}, state => {
  assert.equal(state.configured, true);
  assert.equal(state.serviceError, undefined);
  assert.deepEqual(state.configurationIssues, []);
}));

test('没有云服务绑定时提示绑定而不是要求用户修改模型地址', () => withBridge(undefined, state => {
  assert.equal(state.configured, false);
  assert.match(state.serviceError, /绑定.*3.0/);
  assert.deepEqual(state.configurationIssues, []);
}));

test('真实 HTTP 404 诊断包含接口路径和反向代理排查，不触发供应商回退', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return url.endsWith('/v1/login')
      ? Response.json({ success: true, token: 'a'.repeat(64), user: { id: 'fixture-user', role: 'member', isActive: true } })
      : new Response('not found', { status: 404 });
  });
  const client = new RemoteAuthService('https://auth.example');
  const actor = await client.login(1, 'fixture', 'fixture-password');
  await assert.rejects(client.referenceContext(1, actor.id).call({ op: 'capabilities' }), new RegExp('/api/reference-video.*404.*反向代理'));
  assert.deepEqual(calls, ['https://auth.example/v1/login', 'https://auth.example/api/reference-video']);
});
