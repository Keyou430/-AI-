import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export type ReferenceShot = {
  type: 'talk' | 'scene';
  videoPath?: string;
  audioPath?: string;
  imagePath?: string;
  durationSec?: number;
};

export interface ReferenceCaption { text: string; startSec: number; endSec: number; }
export interface ReferenceRenderOptions { aspectRatio?: '9:16'|'16:9'; subtitles?: ReferenceCaption[]; strictAudio?: boolean; }

export type ReferenceMediaOptions = ReferenceRenderOptions & {
  /** 写入输出文件的 metadata，不依赖字体，也不会改变画面。 */
  identifier?: string;
  visibleLabel?: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  maxShots?: number;
  maxDurationSec?: number;
  maxInputBytes?: number;
};

export type ExportReferenceVideoRequest = ReferenceMediaOptions & {
  shots: ReferenceShot[];
  outputPath: string;
};

export type ReferenceMediaToolPaths = {
  ffmpegPath: string;
  ffprobePath: string;
  source: 'explicit' | 'environment' | 'packaged' | 'path';
};

export type ExportReferenceVideoResult = {
  outputPath: string;
  durationSec: number;
  shotCount: number;
  toolPaths: ReferenceMediaToolPaths;
};

type CommandRunner = (executable: string, args: string[], cwd: string) => Promise<void>;
type ProbeRunner = (executable: string, filePath: string, cwd: string) => Promise<MediaProbe>;

type MediaProbe = {
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoDurationSec?: number;
};

const DEFAULT_MAX_SHOTS = 200;
const DEFAULT_MAX_DURATION_SEC = 60 * 60;
const DEFAULT_MAX_INPUT_BYTES = 2 * 1024 * 1024 * 1024;
const VIDEO_FILTER = 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,format=yuv420p';

function executableNames(name: 'ffmpeg' | 'ffprobe'): string[] {
  return process.platform === 'win32' ? [`${name}.exe`, name] : [name];
}

function existingExecutable(candidate: string): string | undefined {
  try {
    const stat = fsSync.statSync(candidate);
    return stat.isFile() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

function candidateDirectories(): Array<{ directory: string; source: ReferenceMediaToolPaths['source'] }> {
  const directories: Array<{ directory: string; source: ReferenceMediaToolPaths['source'] }> = [];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) {
    directories.push({ directory: path.join(resources, 'reference-media'), source: 'packaged' });
    directories.push({ directory: path.join(resources, 'ffmpeg'), source: 'packaged' });
    directories.push({ directory: path.join(resources, 'tools'), source: 'packaged' });
  }
  directories.push({ directory: path.join(process.cwd(), 'resources', 'reference-media', process.platform + '-' + process.arch), source: 'packaged' });
  directories.push({ directory: path.join(process.cwd(), 'resources', 'reference-media'), source: 'packaged' });
  directories.push({ directory: path.join(process.cwd(), 'resources', 'ffmpeg'), source: 'packaged' });
  return directories;
}

function resolveNamedTool(name: 'ffmpeg' | 'ffprobe'): string | undefined {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const fileName of executableNames(name)) {
      const candidate = existingExecutable(path.join(directory, fileName));
      if (candidate) return candidate;
    }
  }
  return undefined;
}

export function resolveReferenceMediaTools(
  explicitFfmpegPath?: string,
  explicitFfprobePath?: string,
): ReferenceMediaToolPaths {
  if (explicitFfmpegPath && !existingExecutable(explicitFfmpegPath)) throw new Error('指定的 ffmpeg 不存在或不是文件');
  if (explicitFfprobePath && !existingExecutable(explicitFfprobePath)) throw new Error('指定的 ffprobe 不存在或不是文件');
  const explicit = explicitFfmpegPath || explicitFfprobePath;
  const ffmpegCandidates = [explicitFfmpegPath, process.env.REFERENCE_MEDIA_FFMPEG_PATH].filter(Boolean) as string[];
  const ffprobeCandidates = [explicitFfprobePath, process.env.REFERENCE_MEDIA_FFPROBE_PATH].filter(Boolean) as string[];
  for (const { directory, source } of candidateDirectories()) {
    for (const fileName of executableNames('ffmpeg')) ffmpegCandidates.push(path.join(directory, fileName));
    for (const fileName of executableNames('ffprobe')) ffprobeCandidates.push(path.join(directory, fileName));
  }
  if (!explicit) {
    const ffmpegFromPath = resolveNamedTool('ffmpeg');
    const ffprobeFromPath = resolveNamedTool('ffprobe');
    if (ffmpegFromPath) ffmpegCandidates.push(ffmpegFromPath);
    if (ffprobeFromPath) ffprobeCandidates.push(ffprobeFromPath);
  }
  const ffmpegPath = ffmpegCandidates.map(existingExecutable).find(Boolean);
  const ffprobePath = ffprobeCandidates.map(existingExecutable).find(Boolean);
  if (!ffmpegPath || !ffprobePath) {
    throw new Error(
      '本地媒体导出需要可执行的 ffmpeg 与 ffprobe；未找到合法工具。请在授权且许可明确的前提下安装，或设置 REFERENCE_MEDIA_FFMPEG_PATH 与 REFERENCE_MEDIA_FFPROBE_PATH。',
    );
  }
  const source = explicit ? 'explicit' :
    (ffmpegCandidates.includes(process.env.REFERENCE_MEDIA_FFMPEG_PATH ?? '') ||
      ffprobeCandidates.includes(process.env.REFERENCE_MEDIA_FFPROBE_PATH ?? '') ? 'environment' :
      candidateDirectories().some(({ directory }) => ffmpegPath.startsWith(directory)) ? 'packaged' : 'path');
  return { ffmpegPath, ffprobePath, source };
}

function assertFinitePositive(value: number | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} 必须是大于 0 的有限数字。`);
  return value;
}

function assertPath(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!path.isAbsolute(value)) throw new Error(`${label} 必须是绝对路径。`);
  return value;
}

async function defaultRun(executable: string, args: string[], cwd: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', error => reject(new Error(`执行 ${path.basename(executable)} 失败：${error.message}`, { cause: error })));
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(executable)} 退出码 ${code ?? 'unknown'}：${stderr.trim() || '无错误输出'}`));
    });
  });
}

async function defaultProbe(executable: string, filePath: string, cwd: string): Promise<MediaProbe> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', '--', filePath], {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', error => reject(new Error(`执行 ffprobe 失败：${error.message}`, { cause: error })));
    child.once('close', code => {
      if (code !== 0) return reject(new Error(`ffprobe 退出码 ${code ?? 'unknown'}：${stderr.trim() || '无错误输出'}`));
      try {
        const parsed = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; duration?: string }> };
        const durations = [parsed.format?.duration, ...(parsed.streams ?? []).map(stream => stream.duration)]
          .map(value => Number(value)).filter(Number.isFinite).filter(value => value > 0);
        resolve({ durationSec: durations.length ? Math.max(...durations) : 0, videoDurationSec: Number((parsed.streams ?? []).find(s => s.codec_type === 'video')?.duration) || Number(parsed.format?.duration) || 0, hasVideo: (parsed.streams ?? []).some(s => s.codec_type === 'video'), hasAudio: (parsed.streams ?? []).some(s => s.codec_type === 'audio') });
      } catch (error) { reject(new Error(`ffprobe 返回了无法解析的 JSON：${error instanceof Error ? error.message : String(error)}`)); }
    });
  });
}

async function validateInput(filePath: string, label: string, maxInputBytes: number): Promise<void> {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${label} 必须是普通文件，不能是符号链接。`);
  if (stat.size > maxInputBytes) throw new Error(`${label} 超过资源上限 ${maxInputBytes} bytes。`);
}

function audioMap(audioPath: string | undefined): string[] {
  return audioPath ? ['-i', audioPath] : [];
}

async function normalizeShot(
  shot: ReferenceShot,
  index: number,
  workDirectory: string,
  tools: ReferenceMediaToolPaths,
  maxInputBytes: number,
  run: CommandRunner,
  probe: ProbeRunner,
  fontSetting: string,
  options: ReferenceRenderOptions,
): Promise<{ filePath: string; durationSec: number; audioFilePath?: string }> {
  if (!shot || (shot.type !== 'talk' && shot.type !== 'scene')) throw new Error(`shots[${index}].type 无效。`);
  const videoPath = assertPath(shot.videoPath, `shots[${index}].videoPath`);
  const imagePath = assertPath(shot.imagePath, `shots[${index}].imagePath`);
  const audioPath = assertPath(shot.audioPath, `shots[${index}].audioPath`);
  if (!videoPath && !imagePath) throw new Error(`shots[${index}] 缺少 videoPath 或 imagePath。`);
  if (videoPath && imagePath) throw new Error(`shots[${index}] 不能同时提供 videoPath 与 imagePath。`);
  if (shot.type === 'talk' && !videoPath) throw new Error(`shots[${index}] 为 talk 时必须提供 videoPath。`);
  for (const [filePath, label] of [[videoPath, 'videoPath'], [imagePath, 'imagePath'], [audioPath, 'audioPath']] as const) {
    if (filePath) await validateInput(filePath, `shots[${index}].${label}`, maxInputBytes);
  }
  const sourceProbe = videoPath ? await probe(tools.ffprobePath, videoPath, workDirectory) : undefined;
  const audioProbe = audioPath ? await probe(tools.ffprobePath, audioPath, workDirectory) : undefined;
  if (sourceProbe && !sourceProbe.hasVideo) throw new Error(`shots[${index}].videoPath 不包含视频流。`);
  if (audioPath && !audioProbe?.hasAudio) throw new Error(`shots[${index}].audioPath 不包含音频流。`);
  const explicitDuration = assertFinitePositive(shot.durationSec, `shots[${index}].durationSec`);
  if (explicitDuration !== undefined && audioProbe && explicitDuration + 0.001 < audioProbe.durationSec) {
    throw new Error(`shots[${index}].durationSec 小于音频时长，拒绝截断音频。`);
  }
  if(options.strictAudio && (!audioProbe?.hasAudio || !sourceProbe?.hasVideo))throw new Error('完整口播必须包含实际语音和视频流');
  if(options.strictAudio && sourceProbe && audioProbe && (sourceProbe.videoDurationSec ?? sourceProbe.durationSec)+0.1<audioProbe.durationSec)throw new Error('视频短于实际口播，拒绝通过静帧或静音凑成片');
  const durationSec = options.strictAudio ? audioProbe!.durationSec : Math.max(explicitDuration ?? 0, sourceProbe?.durationSec ?? 0, audioProbe?.durationSec ?? 0);
  if (!durationSec) {
    if (!imagePath) throw new Error(`shots[${index}] 无法从媒体探测时长。`);
    throw new Error(`shots[${index}] 为静帧时必须提供 durationSec 或 audioPath。`);
  }
  const output = path.join(workDirectory, `shot-${String(index).padStart(4, '0')}.mp4`);
  const args = ['-y'];
  if (imagePath) args.push('-loop', '1', '-i', imagePath);
  else args.push('-i', videoPath!);
  args.push(...audioMap(audioPath));
  const videoFilter=options.aspectRatio==='9:16'?'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,format=yuv420p':VIDEO_FILTER;
  const visibleFilter = `${videoFilter},drawtext=${fontSetting}:text=AI\\ ${shot.type.toUpperCase()}:fontcolor=white:fontsize=28:box=1:boxcolor=black@0.65:x=24:y=24`;
  args.push('-vf', visibleFilter);
  args.push('-map', '0:v:0');
  if (audioPath) { args.push('-map', '1:a:0'); if(!options.strictAudio)args.push('-af','apad'); }
  else if (sourceProbe?.hasAudio) args.push('-map', '0:a:0');
  else args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-map', '1:a:0');
  args.push('-t', durationSec.toFixed(3), '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', output);
  await run(tools.ffmpegPath, args, workDirectory);
  let audioFilePath: string | undefined;
  if(options.strictAudio){
    // 原始语音无损拼接，避免各MP4的AAC编码延迟及逐片静音累计。
    audioFilePath=path.join(workDirectory,'audio-'+String(index).padStart(4,'0')+'.wav');
    await run(tools.ffmpegPath,['-y','-i',audioPath!,'-map','0:a:0','-t',durationSec.toFixed(6),'-c:a','pcm_s16le','-ar','48000','-ac','2',audioFilePath],workDirectory);
  }
  return { filePath: output, durationSec, ...(audioFilePath?{audioFilePath}:{}) };
}

export async function exportReferenceVideo(
  request: ExportReferenceVideoRequest,
  dependencies: { run?: CommandRunner; probe?: ProbeRunner; subtitleFont?: {path:string;name:string} } = {},
): Promise<ExportReferenceVideoResult> {
  if (!request || !Array.isArray(request.shots) || request.shots.length === 0) throw new Error('shots 必须是非空数组。');
  if(request.aspectRatio!==undefined && request.aspectRatio!=='9:16' && request.aspectRatio!=='16:9')throw new Error('输出比例无效');
  const outputPath = assertPath(request.outputPath, 'outputPath')!;
  const maxShots = request.maxShots ?? DEFAULT_MAX_SHOTS;
  const maxDurationSec = request.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC;
  const maxInputBytes = request.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
  if (!Number.isInteger(maxShots) || maxShots <= 0) throw new Error('maxShots 必须是正整数。');
  assertFinitePositive(maxDurationSec, 'maxDurationSec'); assertFinitePositive(maxInputBytes, 'maxInputBytes');
  if (request.shots.length > maxShots) throw new Error(`shots 数量超过上限 ${maxShots}。`);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const tools = resolveReferenceMediaTools(request.ffmpegPath, request.ffprobePath);
  const workDirectory = await fs.mkdtemp(path.join(path.dirname(outputPath), `.reference-media-${randomUUID()}-`));
  const run = dependencies.run ?? defaultRun;
  const probe = dependencies.probe ?? defaultProbe;
  const temporaryOutput = path.join(workDirectory, 'render.mp4');
  try {
    // 字体复制到工作目录，用固定相对路径规避盘符、中文及引号的滤镜转义。
    const fontPath = existingExecutable(path.join(path.dirname(tools.ffmpegPath), 'watermark.ttf'));
    let fontSetting = 'font=Arial';
    if (fontPath) {
      await validateInput(fontPath, '角标字体', 8 * 1024 * 1024);
      await fs.copyFile(fontPath, path.join(workDirectory, 'ai-watermark.ttf'));
      fontSetting = 'fontfile=ai-watermark.ttf';
    }
    const normalized = [];
    let durationSec = 0;
    for (let index = 0; index < request.shots.length; index += 1) {
      const item = await normalizeShot(request.shots[index], index, workDirectory, tools, maxInputBytes, run, probe, fontSetting, request);
      durationSec += item.durationSec;
      if (durationSec > maxDurationSec) throw new Error(`导出时长超过上限 ${maxDurationSec} 秒。`);
      normalized.push(item);
    }
    const concatFile = path.join(workDirectory, 'concat.txt');
    await fs.writeFile(concatFile, normalized.map(item => "file '"+path.basename(item.filePath)+"'"+(request.strictAudio?'\nduration '+item.durationSec.toFixed(6):'')).join('\n') + '\n', 'utf8');
    const audioConcatFile=path.join(workDirectory,'audio-concat.txt');
    if(request.strictAudio)await fs.writeFile(audioConcatFile,normalized.map(item=>"file '"+path.basename(item.audioFilePath!)+"'").join('\n')+'\n','utf8');
    let subtitleFilter='';
    if(request.subtitles){
      const {buildReferenceSrt,buildReferenceAss,resolveReferenceSubtitleFont}=await import('./referenceProjectMedia');
      const srt=buildReferenceSrt(request.subtitles);
      if(Math.abs(request.subtitles[0].startSec)>0.001 || Math.abs(request.subtitles[request.subtitles.length-1].endSec-durationSec)>0.1)throw new Error('字幕时间轴与整片实际音频不匹配');
      await fs.writeFile(path.join(workDirectory,'captions.srt'),'\uFEFF'+srt,'utf8');
      const subtitleFont=dependencies.subtitleFont || await resolveReferenceSubtitleFont();
      const fonts=path.join(workDirectory,'fonts');await fs.mkdir(fonts);
      await validateInput(subtitleFont.path,'中文字幕字体',64*1024*1024);
      await fs.copyFile(subtitleFont.path,path.join(fonts,'subtitle-font'+path.extname(subtitleFont.path)));
      if(!/^[A-Za-z0-9 .-]+$/.test(subtitleFont.name))throw new Error('字幕字体名称无效');
      await fs.writeFile(path.join(workDirectory,'captions.ass'),buildReferenceAss(request.subtitles,request.aspectRatio||'16:9',subtitleFont.name),'utf8');
      subtitleFilter=',subtitles=filename=captions.ass:fontsdir=fonts';
    }
    const concatArgs = ['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, ...(request.strictAudio?['-f','concat','-safe','0','-i',audioConcatFile]:[]), '-map', '0:v:0', '-map', request.strictAudio?'1:a:0':'0:a:0?', '-vf', `drawtext=${fontSetting}:text=AI\\ SYNTHESIZED:fontcolor=white:fontsize=28:box=1:boxcolor=black@0.65:x=24:y=24${subtitleFilter}`, '-r', '30', '-s', request.aspectRatio==='9:16'?'1080x1920':'1920x1080', '-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart'];
    const identifier = request.visibleLabel ?? request.identifier;
    if(request.strictAudio)concatArgs.push('-t',durationSec.toFixed(6));
    if (identifier) concatArgs.push('-metadata', `comment=${identifier}`, '-metadata', `title=${identifier}`);
    concatArgs.push(temporaryOutput);
    await run(tools.ffmpegPath, concatArgs, workDirectory);
    await fs.stat(temporaryOutput);
    await fs.rename(temporaryOutput, outputPath);
    return { outputPath, durationSec, shotCount: normalized.length, toolPaths: tools };
  } finally {
    await fs.rm(workDirectory, { recursive: true, force: true });
  }
}


