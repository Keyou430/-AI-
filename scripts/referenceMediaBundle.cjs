const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const requiredFiles = ['ffmpeg.exe', 'ffprobe.exe', 'watermark.ttf', 'LICENSE-FFmpeg.txt', 'LICENSE-font.txt', 'SOURCE.txt'];

function verifyReferenceMediaBundle(bundleRoot, options = {}) {
  const root = path.resolve(bundleRoot);
  const manifestPath = path.join(root, 'bundle-manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('缺少媒体资源清单 bundle-manifest.json，禁止打包');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schemaVersion !== 1 || manifest.platform !== 'win32' || manifest.arch !== 'x64') throw new Error('媒体资源清单平台或版本不匹配');
  const upstream = new URL(manifest.upstream?.url || 'invalid:');
  const fromBuilds = upstream.hostname === 'github.com' && upstream.pathname.startsWith('/FFmpeg-Builds/FFmpeg-Builds/releases/download/');
  const fromGyan = upstream.hostname === 'www.gyan.dev' && upstream.pathname.startsWith('/ffmpeg/builds/packages/ffmpeg-');
  if (upstream.protocol !== 'https:' || !(fromBuilds || fromGyan) || upstream.pathname.includes('latest') || upstream.pathname.includes('ffmpeg-release')) throw new Error('媒体来源必须是核验过的固定版本地址，不能使用 latest');
  if (!/^[a-f0-9]{64}$/i.test(manifest.upstream?.sha256 || '')) throw new Error('媒体上游 SHA-256 清单无效');
  if (!manifest.files || Array.isArray(manifest.files) || typeof manifest.files !== 'object') throw new Error('媒体文件清单无效');
  for (const name of requiredFiles) if (!manifest.files[name]) throw new Error('媒体资源清单缺少 ' + name);
  // 先完成全部文件和校验值核验，再允许执行随包程序。
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (path.basename(name) !== name || name === '.' || name === '..' || name.includes('/') || name.includes(String.fromCharCode(92))) throw new Error('媒体清单文件名不允许目录路径');
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('媒体资源必须是普通文件：' + name);
    if (!/^[a-f0-9]{64}$/i.test(String(expected)) || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== expected) throw new Error('媒体资源 SHA-256 校验不匹配：' + name);
  }
  const run = options.run || ((file, args) => execFileSync(file, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  const ffmpeg = path.join(root, 'ffmpeg.exe');
  const ffprobe = path.join(root, 'ffprobe.exe');
  const ffmpegVersion = String(run(ffmpeg, ['-version'])).split(String.fromCharCode(10))[0].trim();
  const ffprobeVersion = String(run(ffprobe, ['-version'])).split(String.fromCharCode(10))[0].trim();
  const encoders = String(run(ffmpeg, ['-hide_banner', '-encoders']));
  if (!encoders.includes('libx264') || !encoders.includes('aac')) throw new Error('媒体工具缺少 libx264/AAC 编码器');
  const filters = String(run(ffmpeg, ['-hide_banner', '-filters']));
  if (!filters.includes('drawtext')) throw new Error('媒体工具缺少 drawtext 滤镜');
  run(ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.1', '-vf', 'drawtext=fontfile=watermark.ttf:text=AI:fontsize=12', '-frames:v', '1', '-f', 'null', '-']);
  return { success: true, bundleRoot: root, ffmpegVersion, ffprobeVersion, checkedFiles: Object.keys(manifest.files).length };
}

module.exports = { verifyReferenceMediaBundle };
if (require.main === module) {
  try { console.log(JSON.stringify(verifyReferenceMediaBundle(process.argv[2] || path.join(__dirname, '../resources/reference-media/win32-x64')), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}