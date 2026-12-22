import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { exportReferenceVideo, resolveReferenceMediaTools } from '../electron/services/referenceMedia';

const require = createRequire(import.meta.url);
const loadVerifier = () => require('../scripts/referenceMediaBundle.cjs').verifyReferenceMediaBundle;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const files = ['ffmpeg.exe', 'ffprobe.exe', 'watermark.ttf', 'LICENSE-FFmpeg.txt', 'LICENSE-font.txt', 'SOURCE.txt'];
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-bundle-'));
  const hashes: Record<string, string> = {};
  for (const name of files) { await fs.writeFile(path.join(root, name), name); hashes[name] = digest(name); }
  const manifest = { schemaVersion: 1, platform: 'win32', arch: 'x64', upstream: { url: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-fixture/ffmpeg.zip', sha256: 'a'.repeat(64) }, files: hashes };
  await fs.writeFile(path.join(root, 'bundle-manifest.json'), JSON.stringify(manifest));
  return { root, manifest };
}
function probe(_file: string, args: string[]) {
  if (args.includes('-encoders')) return ' V..... libx264 H.264 encoder\n A..... aac AAC encoder';
  if (args.includes('-filters')) return ' T.C drawtext draw text';
  return 'ffmpeg version fixture';
}

test('Windows 配置随包提供媒体工具并在打包前检查，而不是依赖系统 PATH', () => {
  const config = require('../electron-builder.universal.cjs');
  assert.ok(config.win.extraResources?.some((entry: { to?: string }) => entry.to === 'reference-media'));
  const hook = typeof config.beforePack === 'string' ? require(config.beforePack) : config.beforePack;
  assert.equal(typeof hook, 'function');
});

test('媒体资源缺失时明确阻止打包', async () => {
  const verify = loadVerifier();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-empty-'));
  try { assert.throws(() => verify(root, { run: probe }), /资源|manifest|清单/); }
  finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('完整清单校验通过并执行版本、编码器、滤镜及字体能力检查', async () => {
  const verify = loadVerifier(); const { root } = await fixture(); const calls: string[][] = [];
  try { const result = verify(root, { run: (file: string, args: string[]) => { calls.push(args); return probe(file, args); } });
    assert.equal(result.success, true); assert.ok(calls.some(args => args.includes('-encoders')));
    assert.ok(calls.some(args => args.includes('-filters'))); assert.ok(calls.some(args => args.join(' ').includes('fontfile=watermark.ttf')));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('校验值不匹配时不执行任何下载的程序', async () => {
  const verify = loadVerifier(); const { root } = await fixture(); let ran = false;
  try { await fs.writeFile(path.join(root, 'ffmpeg.exe'), 'changed');
    assert.throws(() => verify(root, { run: () => { ran = true; return ''; } }), /校验|SHA|hash/); assert.equal(ran, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('缺少字体或 H.264 编码器时不能生成交付包', async () => {
  const verify = loadVerifier(); const { root } = await fixture();
  try { assert.throws(() => verify(root, { run: () => 'only aac drawtext' }), /libx264|编码器/);
    await fs.unlink(path.join(root, 'watermark.ttf')); assert.throws(() => verify(root, { run: probe }), /watermark|字体|缺少|ENOENT/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('资源清单拒绝目录穿越和浮动 latest 下载地址', async () => {
  const verify = loadVerifier(); const { root, manifest } = await fixture();
  try { manifest.files['../outside.exe'] = digest('outside'); await fs.writeFile(path.join(root, 'bundle-manifest.json'), JSON.stringify(manifest));
    assert.throws(() => verify(root, { run: probe }), /路径|文件名|清单/); delete manifest.files['../outside.exe'];
    manifest.upstream.url = manifest.upstream.url.replace('autobuild-fixture', 'latest'); await fs.writeFile(path.join(root, 'bundle-manifest.json'), JSON.stringify(manifest));
    assert.throws(() => verify(root, { run: probe }), /固定|latest|版本/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('媒体导出将随包字体复制到工作目录，以相对路径处理中文、空格和引号目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "媒体 '资源'-"));
  try { const ffmpegPath = path.join(root, 'ffmpeg.exe'), ffprobePath = path.join(root, 'ffprobe.exe');
    for (const name of ['ffmpeg.exe', 'ffprobe.exe', 'watermark.ttf', 'scene.png']) await fs.writeFile(path.join(root, name), name);
    const filters: string[] = []; await exportReferenceVideo({ shots: [{ type: 'scene', imagePath: path.join(root, 'scene.png'), durationSec: 0.2 }], outputPath: path.join(root, 'out.mp4'), ffmpegPath, ffprobePath }, {
      run: async (_file, args, cwd) => { assert.equal(await fs.readFile(path.join(cwd, 'ai-watermark.ttf'), 'utf8'), 'watermark.ttf'); filters.push(args[args.indexOf('-vf') + 1]); await fs.writeFile(args.at(-1)!, 'mock-output'); },
    });
    assert.equal(filters.length, 2); for (const filter of filters) { assert.ok(filter.includes('fontfile=ai-watermark.ttf')); assert.ok(!filter.includes(root)); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('允许官网列出的 Gyan 固定版本源，不允许将浮动别名当版本锁定', async () => {
  const verify = loadVerifier(); const { root, manifest } = await fixture();
  try { manifest.upstream.url = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip';
    await fs.writeFile(path.join(root, 'bundle-manifest.json'), JSON.stringify(manifest)); assert.equal(verify(root, { run: probe }).success, true);
    manifest.upstream.url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
    await fs.writeFile(path.join(root, 'bundle-manifest.json'), JSON.stringify(manifest)); assert.throws(() => verify(root, { run: probe }), /固定|latest|版本/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('自动发现安装资源目录，显式错误路径不能偷偷改用其他工具', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-installed-'));
  const descriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  const oldFfmpeg = process.env.REFERENCE_MEDIA_FFMPEG_PATH, oldProbe = process.env.REFERENCE_MEDIA_FFPROBE_PATH;
  try { const resources = path.join(root, 'resources'), tools = path.join(resources, 'reference-media'); await fs.mkdir(tools, { recursive:true });
    const ffmpeg = path.join(tools,'ffmpeg.exe'), ffprobe = path.join(tools,'ffprobe.exe'); await fs.writeFile(ffmpeg,'fixture'); await fs.writeFile(ffprobe,'fixture');
    Object.defineProperty(process,'resourcesPath',{configurable:true,value:resources}); delete process.env.REFERENCE_MEDIA_FFMPEG_PATH; delete process.env.REFERENCE_MEDIA_FFPROBE_PATH;
    const result = resolveReferenceMediaTools(); assert.equal(result.ffmpegPath,ffmpeg); assert.equal(result.ffprobePath,ffprobe); assert.equal(result.source,'packaged');
    assert.throws(() => resolveReferenceMediaTools(path.join(root,'missing.exe'),ffprobe), /指定|ffmpeg|不存在/);
  } finally { if(descriptor)Object.defineProperty(process,'resourcesPath',descriptor);else delete (process as unknown as {resourcesPath?:string}).resourcesPath;
    if(oldFfmpeg===undefined)delete process.env.REFERENCE_MEDIA_FFMPEG_PATH;else process.env.REFERENCE_MEDIA_FFMPEG_PATH=oldFfmpeg;
    if(oldProbe===undefined)delete process.env.REFERENCE_MEDIA_FFPROBE_PATH;else process.env.REFERENCE_MEDIA_FFPROBE_PATH=oldProbe;await fs.rm(root,{recursive:true,force:true}); }
});