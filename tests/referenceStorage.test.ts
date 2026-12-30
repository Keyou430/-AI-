import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageLocationService } from '../electron/services/storageLocation';

async function withDirectories(run: (source: string, target: string, root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-storage-'));
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  await fs.mkdir(source); await fs.mkdir(target);
  try { await run(source, target, root); }
  finally { assert.equal(path.dirname(root), os.tmpdir()); await fs.rm(root, { recursive: true, force: true }); }
}

async function seedDatabase(source: string) {
  await fs.writeFile(path.join(source, 'video-remix-history.sqlite'), 'db');
}

async function seedReferenceTree(source: string) {
  const root = path.join(source, 'reference-video-v3');
  await fs.mkdir(path.join(root, 'owner-a', 'assets'), { recursive: true });
  await fs.mkdir(path.join(root, 'owner-a', 'drafts'), { recursive: true });
  await fs.mkdir(path.join(root, 'owner-a', 'withdrawal-queue'), { recursive: true });
  await fs.writeFile(path.join(root, 'owner-a', 'store.json'), '{"projects":[]}');
  await fs.writeFile(path.join(root, 'owner-a', 'assets', 'voice.wav'), 'voice');
  await fs.writeFile(path.join(root, 'owner-a', 'drafts', 'draft.json'), '{"status":"draft"}');
  await fs.writeFile(path.join(root, 'owner-a', 'withdrawal-queue', 'job.json'), '{"status":"pending"}');
}

test('迁移数据库、图文素材及 reference-video-v3 全部账号子树，源文件保留', async () => {
  await withDirectories(async (source, target) => {
    await seedDatabase(source);
    await fs.mkdir(path.join(source, 'image-text-assets')); await fs.writeFile(path.join(source, 'image-text-assets', 'image-1'), 'png');
    await seedReferenceTree(source);
    const service = new StorageLocationService(source);
    service.schedule(target);
    assert.equal(service.activatePending(), realpathSync(target));
    for (const relative of [
      'video-remix-history.sqlite', 'image-text-assets/image-1',
      'reference-video-v3/owner-a/store.json', 'reference-video-v3/owner-a/assets/voice.wav',
      'reference-video-v3/owner-a/drafts/draft.json', 'reference-video-v3/owner-a/withdrawal-queue/job.json',
    ]) {
      assert.equal(await fs.readFile(path.join(target, relative), 'utf8'), await fs.readFile(path.join(source, relative), 'utf8'));
    }
    assert.equal((await fs.readdir(path.join(source, 'reference-video-v3'))).includes('owner-a'), true);
  });
});

test('reference-video-v3 任意层级出现符号链接时拒绝并回滚本次创建文件', async (t) => {
  await withDirectories(async (source, target) => {
    await seedDatabase(source); await seedReferenceTree(source);
    const outside = path.join(source, '..', 'outside-reference.txt'); await fs.writeFile(outside, 'outside');
    try { await fs.symlink(outside, path.join(source, 'reference-video-v3', 'owner-a', 'assets', 'link.txt')); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('当前 Windows 临时目录无权限创建符号链接'); return; } throw error; }
    const service = new StorageLocationService(source); service.schedule(target);
    assert.equal(service.activatePending(), source);
    assert.equal(await fs.readFile(path.join(source, 'video-remix-history.sqlite'), 'utf8'), 'db');
    await assert.rejects(fs.access(path.join(target, 'video-remix-history.sqlite')));
    await assert.rejects(fs.access(path.join(target, 'reference-video-v3')));
    assert.match(service.get().migrationError ?? '', /符号链接|素材/);
    await fs.rm(outside, { force: true });
  });
});

test('拒绝把目标放在源子树内，也拒绝把源放在目标子树内', async () => {
  await withDirectories(async (source, target) => {
    await seedDatabase(source);
    const child = path.join(source, 'child'); await fs.mkdir(child);
    assert.throws(() => new StorageLocationService(source).schedule(child), /重叠|源目录/);
    const parent = path.join(path.dirname(source), 'parent'); await fs.mkdir(parent);
    const nestedSource = path.join(parent, 'source'); await fs.mkdir(nestedSource);
    await fs.writeFile(path.join(nestedSource, 'video-remix-history.sqlite'), 'db');
    assert.throws(() => new StorageLocationService(nestedSource).schedule(parent), /重叠|源目录/);
  });
});

test('目标已有 reference-video-v3 时拒绝覆盖并保留目标内容', async () => {
  await withDirectories(async (source, target) => {
    await seedDatabase(source); await seedReferenceTree(source);
    await fs.mkdir(path.join(target, 'reference-video-v3')); await fs.writeFile(path.join(target, 'reference-video-v3', 'keep.txt'), 'keep');
    assert.throws(() => new StorageLocationService(source).schedule(target), /参考视频素材/);
    assert.equal(await fs.readFile(path.join(target, 'reference-video-v3', 'keep.txt'), 'utf8'), 'keep');
  });
});

test('迁移中遇到后续非法文件时只回滚本次创建内容，不删除源', async (t) => {
  await withDirectories(async (source, target) => {
    await seedDatabase(source); await seedReferenceTree(source);
    const nested = path.join(source, 'reference-video-v3', 'owner-a', 'drafts');
    const outside = path.join(source, '..', 'outside-draft.txt'); await fs.writeFile(outside, 'outside');
    try { await fs.symlink(outside, path.join(nested, 'bad-link')); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('当前 Windows 临时目录无权限创建符号链接'); return; } throw error; }
    const service = new StorageLocationService(source); service.schedule(target);
    assert.equal(service.activatePending(), source);
    assert.equal(await fs.readFile(path.join(source, 'reference-video-v3', 'owner-a', 'drafts', 'draft.json'), 'utf8'), '{"status":"draft"}');
    await assert.rejects(fs.access(path.join(target, 'video-remix-history.sqlite')));
    await assert.rejects(fs.access(path.join(target, 'reference-video-v3')));
    await fs.rm(outside, { force: true });
  });
});
