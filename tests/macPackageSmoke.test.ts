import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const { findMacApp, verifyMetadata } = require('../scripts/macPackageSmoke.cjs');

test('Mac 包定位仅接受唯一 app，不猜测旧产物或空目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mac-package-test-'));
  try {
    await assert.rejects(findMacApp(root), /唯一/);
    const app = path.join(root, 'mac-arm64', '视频二创 AI 助手.app');
    await fs.mkdir(app, { recursive: true });
    assert.equal(await findMacApp(root), app);
    await fs.mkdir(path.join(root, 'mac', 'old.app'), { recursive: true });
    await assert.rejects(findMacApp(root), /唯一/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Mac 载荷校验拒绝错误版本、本机管理员实现和嵌入授权地址', () => {
  const metadata = { version: '2.1.2', authMode: 'remote' };
  const config = { binding: 'installation' };
  assert.doesNotThrow(() => verifyMetadata(metadata, config, false, '2.1.2'));
  assert.throws(() => verifyMetadata(metadata, config, false, '2.1.3'), /版本/);
  assert.throws(() => verifyMetadata({ ...metadata, authMode: 'local' }, config, false, '2.1.2'), /远程/);
  assert.throws(() => verifyMetadata(metadata, { ...config, url: 'https://example.com' }, false, '2.1.2'), /绑定/);
  assert.throws(() => verifyMetadata(metadata, config, true, '2.1.2'), /管理员/);
});
