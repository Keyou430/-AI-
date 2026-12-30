import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';

test('多图载荷在客户端处理，不经过旧 HTTP 限额或鉴权服务器，仍返回 HappyWan 风险标识', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-transport3-'));
  try {
    let requests = 0;
    const runtime = createLocalReferenceRuntime({ dataDirectory: directory, ownerId: 'fixture-owner', forbiddenOrigins: ['https://auth.example'], fetch: async () => { requests++; throw Error('Capability checks must remain local'); } });
    const profile = { role: 'video' as const, protocol: 'dashscope-happywan' as const, endpoint: 'https://compatible.example', model: 'happywan', apiKey: 'transport-fixture-secret' };
    const id = referenceProfileId(profile);
    const response = await runtime.call({ op: 'capabilities', referenceRouting: { active: { voice: '', frame: '', video: id }, profiles: { [id]: profile } }, imageDataUrls: ['data:image/png;base64,' + Buffer.alloc(7 * 1024 * 1024).toString('base64')] });
    assert.equal(response.routingVersion, 1);
    assert.equal(response.execution, 'local');
    assert.equal(response.videoRiskRequired, true);
    assert.equal(JSON.stringify(response).includes(profile.apiKey), false);
    assert.equal(requests, 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
