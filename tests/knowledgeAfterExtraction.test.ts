import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { LocalSQLiteManager } from '../electron/db/sqliteService';
import { parseKnowledgeBuffer } from '../electron/services/knowledgeParser';
import { buildUserPrompt } from '../src/lib/promptBuilder';
import type { ParsedVideoInfo } from '../src/types';

const memory = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => memory.get(key) || null,
  setItem: (key: string, value: string) => memory.set(key, value),
  removeItem: (key: string) => memory.delete(key),
} });
Object.assign(globalThis, { window: { localStorage: globalThis.localStorage } });
const { useAppStore } = require('../src/store/useAppStore') as typeof import('../src/store/useAppStore');
const { extractAndRoute } = require('../src/services/contentExtraction') as typeof import('../src/services/contentExtraction');
const { uploadAndParseKnowledgeFileClient } = require('../src/services/ipcClient') as typeof import('../src/services/ipcClient');

test('提取后新增知识库经解析、落库、刷新后进入下一次二创，停用后移除且不重复提取', async () => {
  const cacheDirectory = path.resolve('.build-cache');
  await fs.mkdir(cacheDirectory, { recursive: true });
  const directory = await fs.mkdtemp(path.join(cacheDirectory, 'knowledge-after-extraction-'));
  const database = new LocalSQLiteManager(directory);
  let extractionCount = 0;
  const source: ParsedVideoInfo = {
    platform: 'douyin', extractedUrl: 'https://www.douyin.com/video/1234567890123456789',
    title: '广东司机租车', author: '测试作者', durationSec: 30, contentKind: 'video',
    transcript: '广东这么多家租赁公司，为什么货运司机选择我们家租车？',
    visualSummary: '新能源货车停放在门店前', suggestedCameraWork: '',
  };
  const newKnowledge = '【新增业务资料】吉利远程新能源货车和多拉大面，一个月起租，维修保养易损件全包，修车免费换车。';
  try {
    await database.ensureInitialized();
    Object.assign(globalThis, { window: { btoa: globalThis.btoa, electronAPI: {
      parseVideo: async () => { extractionCount++; return { success: true, data: source }; },
      parseKnowledgeBuffer: async (payload: { name: string; sizeBytes: number; base64Data: string }) => {
        const parsed = await parseKnowledgeBuffer({ ...payload, buffer: Buffer.from(payload.base64Data, 'base64') });
        const doc = await database.upsertKnowledgeDoc({ ...parsed, id: 'new-truck-doc', uploadedAt: new Date().toISOString(), enabled: true });
        return { success: true, doc };
      },
      listKnowledgeDocsFromDB: async () => ({ success: true, docs: await database.listKnowledgeDocs() }),
      getDatabaseInfo: async () => ({ success: true, info: await database.getDatabaseInfo() }),
      toggleKnowledgeDocInDB: async ({ id, enabled }: { id: string; enabled: boolean }) => ({ success: await database.toggleKnowledgeDoc(id, enabled) }),
    } } });
    useAppStore.setState({ ...useAppStore.getInitialState() });
    await extractAndRoute(source.extractedUrl);
    const buildCurrentPrompt = () => {
      const state = useAppStore.getState();
      assert.ok(state.parsedVideo);
      return buildUserPrompt({ videoInfo: state.parsedVideo, editedTranscript: state.editedTranscript,
        editedVisualSummary: state.editedVisualSummary, targetDurationSec: state.targetDurationSec,
        userCameraWork: state.userCameraWork, companyBusinessProfile: state.settings.companyBusinessProfile,
        keywords: state.keywords, knowledgeDocs: state.knowledgeDocs });
    };
    const beforeImport = buildCurrentPrompt();
    assert.ok(!beforeImport.includes(newKnowledge));
    await uploadAndParseKnowledgeFileClient(new File([newKnowledge], '提取后新增货车知识库.txt', { type: 'text/plain' }));
    await useAppStore.getState().loadKnowledgeDocsFromSQLite();
    const afterImport = buildCurrentPrompt();
    assert.ok(afterImport.includes(newKnowledge));
    assert.doesNotMatch(afterImport, /冷萃|咖啡液|冲调饮品/);
    assert.equal(useAppStore.getState().knowledgeDocs[0].charCount, newKnowledge.length);
    assert.equal(extractionCount, 1);
    assert.deepEqual(useAppStore.getState().parsedVideo, source);
    assert.equal(useAppStore.getState().editedTranscript, source.transcript);
    // 生成请求在发出时已固定；新知识仅进入下一次请求，不会追改已有请求。
    assert.ok(!beforeImport.includes(newKnowledge));
    await useAppStore.getState().toggleKnowledgeDoc('new-truck-doc');
    assert.ok(!buildCurrentPrompt().includes(newKnowledge));
    await useAppStore.getState().toggleKnowledgeDoc('new-truck-doc');
    assert.ok(buildCurrentPrompt().includes(newKnowledge));
    assert.equal(extractionCount, 1);
  } finally {
    database.close();
    assert.ok(path.resolve(directory).startsWith(cacheDirectory + path.sep));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
