import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createReferenceDesktopBridge, type ReferenceDesktopBridgeDeps, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';
import { RuntimeLogger } from '../electron/services/runtimeLogger';

const wav = 'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const privateName = '仅本机保留的私密音色名称';

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-voice-library-'));
  t.after(async () => { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); await fs.rm(root, { recursive: true, force: true }); });
  const calls: string[] = [], events: Array<{ event: string; details: unknown }> = [];
  const logger = new RuntimeLogger(path.join(root, 'logs'));
  let source = 'sample.m4a', failLogs = false;
  const deps: ReferenceDesktopBridgeDeps = {
    root, defaultMaterialUse: true, listHistory: async () => [], getHistory: async () => undefined,
    exportVideo: async () => { throw Error('不允许合成'); },
    cloud: async (_owner, request) => {
      calls.push(String(request.op));
      assert.equal(request.op, 'capabilities', '本地音色管理不得触发云端操作');
      return { singleVideoWorkflowVersion: 1, singleVideoReady: true, videoProtocol: 'dashscope-happywan', providers: { wan: true }, mediaHost: true };
    },
    media: {
      choose: async () => [path.join(root, source)],
      prepare: async (_source, target) => {
        await fs.writeFile(target, 'private-media-content');
        return { type: source.endsWith('.mp3') ? 'audio/mpeg' : 'audio/mp4', durationMs: 10000, size: 21, hasAudio: true };
      },
      extractVoice: async (_source, target) => {
        await fs.writeFile(target, Buffer.from(wav, 'base64'));
        return { type: 'audio/wav', durationMs: 5000, size: 44, hasAudio: true };
      },
    },
    logger: { write(level, event, details) {
      if (failLogs) throw Error('模拟日志写入失败');
      events.push({ event, details }); logger.write(level, event, details);
    } },
  };
  let bridge = createReferenceDesktopBridge(deps);
  const run = (request: ReferenceVideoRequest, owner = 'owner-a') => bridge.run(owner, request);
  const ok = async (request: ReferenceVideoRequest, owner?: string) => { const result = await run(request, owner); assert.equal(result.success, true, result.error); return result.data as any; };
  const directory = path.join(root, createHash('sha256').update('owner-a').digest('hex').slice(0, 32));
  const storeFile = path.join(directory, 'reference-video.json');
  const read = async () => JSON.parse(await fs.readFile(storeFile, 'utf8'));
  const record = async () => (await ok({ op: 'assets.record', mimeType: 'audio/wav', data: wav })).asset;
  const state = (owner?: string) => ok({ op: 'state', mode: 'single-pass' }, owner);
  const blockSave = async (action: () => Promise<void>) => {
    const backup = storeFile + '.backup';
    await fs.rename(storeFile, backup); await fs.mkdir(storeFile);
    try { await action(); } finally { await fs.rmdir(storeFile); await fs.rename(backup, storeFile); }
  };
  return { root, directory, run, ok, read, record, state, blockSave, events, calls,
    restart() { bridge = createReferenceDesktopBridge(deps); },
    setSource(value: string) { source = value; }, failLogs() { failLogs = true; },
  };
}

test('音色名称和当前选择按账号留存，重启后恢复且文件身份不变', async t => {
  const f = await fixture(t); const first = await f.record(), second = await f.record();
  assert.equal((await f.state()).referenceAudioId, second.id);
  const before = (await f.read()).assets.find((a: any) => a.id === first.id);
  await f.ok({ op: 'assets.rename', assetId: first.id, name: '  ' + privateName + '  ' });
  await f.ok({ op: 'voice.select', assetId: first.id }); f.restart();
  const state = await f.state(), after = (await f.read()).assets.find((a: any) => a.id === first.id);
  assert.equal(state.referenceAudioId, first.id); assert.equal(state.assets.find((a: any) => a.id === first.id).name, privateName);
  for (const key of ['id', 'relativePath', 'bytesSha256']) assert.equal(after[key], before[key]);
  assert.deepEqual(await fs.readFile(path.join(f.directory, after.relativePath)), Buffer.from(wav, 'base64'));
  assert.equal((await f.state('owner-b')).referenceAudioId, null);
});

test('音色名称拒绝空白、非字符串、超长和控制字符，支持 80 字符与重名', async t => {
  const f = await fixture(t); const first = await f.record(), second = await f.record();
  for (const name of ['', '   ', null, 123, '字'.repeat(81), '名称' + String.fromCharCode(10), '名称' + String.fromCharCode(0)]) {
    assert.equal((await f.run({ op: 'assets.rename', assetId: first.id, name })).success, false);
    assert.equal((await f.read()).assets.find((a: any) => a.id === first.id).name, first.name);
  }
  const name = '字'.repeat(80);
  await f.ok({ op: 'assets.rename', assetId: first.id, name });
  await f.ok({ op: 'assets.rename', assetId: second.id, name });
  assert.equal((await f.read()).assets.filter((a: any) => a.name === name).length, 2);
});

test('命名和选择拒绝其他账号、非音色与未知素材，不发起收费调用', async t => {
  const f = await fixture(t); const first = await f.record();
  const imported = await f.ok({ op: 'assets.media.import', kind: 'voiceSource' });
  for (const assetId of [imported.imported[0].id, 'missing']) {
    assert.equal((await f.run({ op: 'assets.rename', assetId, name: '声音' })).success, false);
    assert.equal((await f.run({ op: 'voice.select', assetId })).success, false);
  }
  for (const op of ['assets.rename', 'voice.select'] as const) assert.equal((await f.run({ op, assetId: first.id, name: '其他账号' }, 'owner-b')).success, false);
  assert.equal(f.calls.length, 0);
});

test('直接导入和提取自动保存并切换音色，改名不切换当前声音', async t => {
  const f = await fixture(t); const first = await f.record();
  f.setSource('direct.mp3'); const direct = (await f.ok({ op: 'assets.media.import', kind: 'voiceSource' })).imported[0];
  f.restart(); assert.equal((await f.state()).referenceAudioId, direct.id);
  f.setSource('clip.m4a'); const source = (await f.ok({ op: 'assets.media.import', kind: 'voiceSource' })).imported[0];
  const extracted = (await f.ok({ op: 'assets.voice.extract', assetId: source.id, startMs: 0, endMs: 5000 })).asset;
  f.restart(); assert.equal((await f.state()).referenceAudioId, extracted.id);
  await f.ok({ op: 'assets.rename', assetId: first.id, name: '原有声音' });
  assert.equal((await f.state()).referenceAudioId, extracted.id);
  assert.ok(f.calls.every(op => op === 'capabilities'));
});

test('删除当前音色选择剩余有效项，删除全部后清空且不能选回已删项', async t => {
  const f = await fixture(t); const first = await f.record(), second = await f.record();
  await f.ok({ op: 'assets.remove', assetId: second.id }); f.restart();
  assert.equal((await f.state()).referenceAudioId, first.id);
  assert.equal((await f.run({ op: 'voice.select', assetId: second.id })).success, false);
  await f.ok({ op: 'assets.remove', assetId: first.id }); f.restart();
  assert.equal((await f.state()).referenceAudioId, null);
});

test('旧数据缺失选择字段时兼容最后一个有效音色，文件丢失后不再使用', async t => {
  const f = await fixture(t); const first = await f.record(), second = await f.record();
  const data = await f.read(); delete data.referenceAudioId;
  await fs.writeFile(path.join(f.directory, 'reference-video.json'), JSON.stringify(data)); f.restart();
  assert.equal((await f.state()).referenceAudioId, second.id);
  await fs.unlink(path.join(f.directory, data.assets.find((a: any) => a.id === second.id).relativePath));
  await f.ok({ op: 'asset.preview', assetId: second.id });
  assert.equal((await f.state()).referenceAudioId, first.id);
  assert.equal((await f.run({ op: 'voice.select', assetId: second.id })).success, false);
});

test('命名与选择保存失败回滚内存，不显示成功也不改变重启后的选择', async t => {
  const f = await fixture(t); const first = await f.record(), second = await f.record();
  await f.blockSave(async () => {
    assert.equal((await f.run({ op: 'assets.rename', assetId: first.id, name: '不能保存的名字' })).success, false);
    assert.equal((await f.run({ op: 'voice.select', assetId: first.id })).success, false);
  });
  const state = await f.state(); assert.equal(state.referenceAudioId, second.id);
  assert.equal(state.assets.find((a: any) => a.id === first.id).name, first.name);
  f.restart(); assert.equal((await f.state()).referenceAudioId, second.id);
  assert.ok(!f.events.some(e => e.event === 'reference.voice.renamed' || e.event === 'reference.voice.selected'));
});

test('提取或录音落盘失败保留旧选择，不留虚假录样索引', async t => {
  const f = await fixture(t); const first = await f.record();
  const source = (await f.ok({ op: 'assets.media.import', kind: 'voiceSource' })).imported[0];
  await f.blockSave(async () => {
    assert.equal((await f.run({ op: 'assets.voice.extract', assetId: source.id, startMs: 0, endMs: 5000 })).success, false);
    assert.equal((await f.run({ op: 'assets.record', mimeType: 'audio/wav', data: wav })).success, false);
  });
  const state = await f.state(); assert.equal(state.referenceAudioId, first.id);
  assert.equal(state.assets.filter((a: any) => a.role === 'recording').length, 1);
});

test('音色日志包含固定事件和操作编号，不包含名称、音频与请求正文', async t => {
  const f = await fixture(t); const first = await f.record(); await f.record();
  await f.ok({ op: 'assets.rename', assetId: first.id, name: privateName });
  await f.ok({ op: 'voice.select', assetId: first.id });
  const events = f.events.map(e => e.event);
  for (const event of ['reference.voice.saved', 'reference.voice.renamed', 'reference.voice.selected']) assert.ok(events.includes(event), event);
  const text = JSON.stringify(f.events);
  for (const value of [privateName, wav, 'private-media-content', '不能保存的名字']) assert.ok(!text.includes(value), value);
  const files = await fs.readdir(path.join(f.root, 'logs'));
  const logs = (await Promise.all(files.filter(name => name.endsWith('.log')).map(name => fs.readFile(path.join(f.root, 'logs', name), 'utf8')))).join('');
  assert.match(logs, /operationId/); assert.match(logs, /assets[.]rename/); assert.match(logs, /voice[.]select/);
  assert.ok(!logs.includes(privateName)); assert.ok(!logs.includes(wav));
});

test('日志写入异常不阻断命名、选择、保存，也不触发额外云端请求', async t => {
  const f = await fixture(t); f.failLogs(); const first = await f.record();
  await f.ok({ op: 'assets.rename', assetId: first.id, name: privateName });
  await f.ok({ op: 'voice.select', assetId: first.id }); f.restart();
  assert.equal((await f.state()).referenceAudioId, first.id);
  assert.equal((await f.read()).assets[0].name, privateName);
  assert.deepEqual(f.calls, ['capabilities']);
});
