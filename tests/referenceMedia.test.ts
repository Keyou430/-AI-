import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { exportReferenceVideo, resolveReferenceMediaTools } from '../electron/services/referenceMedia';

const fixture = async (directory: string, name: string) => {
  const file = path.join(directory, name);
  await fs.writeFile(file, 'fixture');
  return file;
};

function fakeDependencies(calls: Array<{ executable: string; args: string[] }>, durations: Record<string, number> = {}) {
  return {
    probe: async (_executable: string, filePath: string) => ({ durationSec: durations[filePath] ?? 2, hasVideo: filePath.endsWith('.mp4'), hasAudio: filePath.endsWith('.wav') || filePath.endsWith('.mp3') }),
    run: async (executable: string, args: string[]) => {
      calls.push({ executable, args });
      const output = args.at(-1)!;
      await fs.writeFile(output, 'rendered');
    },
  };
}

test('发现合法本机工具，缺任一工具时明确失败', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-tools-'));
  try {
    const ffmpeg = process.execPath;
    const ffprobe = process.execPath;
    assert.equal(resolveReferenceMediaTools(ffmpeg, ffprobe).source, 'explicit');
    assert.throws(() => resolveReferenceMediaTools(path.join(directory, 'missing'), ffprobe));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('静帧、音轨替换、标识、拼接使用确定参数并原子落盘', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-export-'));
  try {
    const image = await fixture(directory, 'scene.png');
    const audio = await fixture(directory, 'voice.wav');
    const outputPath = path.join(directory, 'out.mp4');
    const calls: Array<{ executable: string; args: string[] }> = [];
    const result = await exportReferenceVideo({
      shots: [{ type: 'scene', imagePath: image, audioPath: audio }], outputPath,
      identifier: 'shot-001', ffmpegPath: process.execPath, ffprobePath: process.execPath,
    }, fakeDependencies(calls, { [audio]: 4 }));
    assert.equal(result.durationSec, 4); assert.equal(result.shotCount, 1); assert.equal(await fs.readFile(outputPath, 'utf8'), 'rendered');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args.slice(0, 6), ['-y', '-loop', '1', '-i', image, '-i']);
    assert.equal(calls[0].args[6], audio);
    assert.ok(calls[0].args.includes('-t') && calls[0].args.includes('4.000'));
    assert.ok(calls[1].args.includes('-movflags') && calls[1].args.includes('+faststart'));
    assert.ok(calls[1].args.includes('-metadata') && calls[1].args.includes('comment=shot-001'));
    assert.equal(calls[1].args.includes('title=shot-001'), true);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('显式时长短于音频时拒绝截音，失败时不留下输出', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-errors-'));
  try {
    const video = await fixture(directory, 'talk.mp4'); const audio = await fixture(directory, 'voice.wav'); const output = path.join(directory, 'out.mp4');
    await assert.rejects(exportReferenceVideo({ shots: [{ type: 'talk', videoPath: video, audioPath: audio, durationSec: 1 }], outputPath: output, ffmpegPath: process.execPath, ffprobePath: process.execPath }, fakeDependencies([], { [video]: 2, [audio]: 3 })), /拒绝截断音频/);
    await assert.rejects(fs.stat(output));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('ffmpeg 失败时原有目标文件保持不变', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-atomic-'));
  try {
    const image = await fixture(directory, 'scene.png');
    const output = path.join(directory, 'out.mp4');
    await fs.writeFile(output, 'previous');
    const probe = async () => ({ durationSec: 1, hasVideo: false, hasAudio: false });
    const run = async () => { throw new Error('ffmpeg fixture failure'); };
    await assert.rejects(exportReferenceVideo({ shots: [{ type: 'scene', imagePath: image, durationSec: 1 }], outputPath: output, ffmpegPath: process.execPath, ffprobePath: process.execPath }, { run, probe }), /ffmpeg fixture failure/);
    assert.equal(await fs.readFile(output, 'utf8'), 'previous');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('资源上限和缺少素材在调用 ffmpeg 前失败', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-limits-'));
  try {
    const image = await fixture(directory, 'scene.png'); let called = false;
    await assert.rejects(exportReferenceVideo({ shots: [{ type: 'scene', imagePath: image, durationSec: 1 }], outputPath: path.join(directory, 'out.mp4'), maxShots: 0, ffmpegPath: process.execPath, ffprobePath: process.execPath }, { run: async () => { called = true; }, probe: async () => ({ durationSec: 1, hasVideo: false, hasAudio: false }) }), /maxShots/);
    assert.equal(called, false);
    await assert.rejects(exportReferenceVideo({ shots: [{ type: 'scene', durationSec: 1 }], outputPath: path.join(directory, 'out.mp4'), ffmpegPath: process.execPath, ffprobePath: process.execPath }, fakeDependencies([])), /缺少 videoPath 或 imagePath/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});


