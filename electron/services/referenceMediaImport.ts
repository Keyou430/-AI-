import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveReferenceMediaTools } from './referenceMedia';

export type ReferenceImportKind = 'voiceSource' | 'referenceVideo';
export interface ReferenceImportedMedia { type: string; size: number; durationMs: number; hasAudio: boolean; }
export interface ReferenceMediaImportDriver {
  choose(kind: ReferenceImportKind): Promise<string[] | undefined>;
  prepare(source: string, target: string, kind: ReferenceImportKind): Promise<ReferenceImportedMedia>;
  extractVoice(source: string, target: string, startMs: number, endMs: number, nativeAudio?: boolean): Promise<ReferenceImportedMedia>;
}
const MAX_BYTES = 200 * 1024 * 1024;
const TYPES: Record<string, string> = { '.wav':'audio/wav', '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.mp4':'video/mp4', '.mov':'video/quicktime' };
const DEMUXERS: Record<string, string> = { '.wav':'wav', '.mp3':'mp3', '.m4a':'mov', '.mp4':'mov', '.mov':'mov' };
function reject(code: string, message: string): never { throw Object.assign(new Error(message), {code}); }

export function validateVoiceRange(durationMs: number, startMs: unknown, endMs: unknown, nativeAudio = false): { startMs: number; endMs: number } {
  // 原生参考声音与旧TTS录样采用各自契约，避免放开新流程时改坏历史入口。
  const minMs = nativeAudio ? 2000 : 5000, maxMs = nativeAudio ? 45000 : 60000;
  if (typeof startMs !== 'number' || typeof endMs !== 'number' || !Number.isFinite(durationMs) || !Number.isInteger(startMs) || !Number.isInteger(endMs) || startMs < 0 || endMs > durationMs || endMs - startMs < minMs || endMs - startMs > maxMs) {
    reject('VOICE_RANGE_INVALID', '请选择源文件内 ' + minMs / 1000 + '～' + maxMs / 1000 + ' 秒的声音片段，起止时间不能越界；建议录样 10～20 秒。');
  }
  return {startMs, endMs};
}
export function validateReferenceVideoBatch(items: Array<{durationMs?: number; size?: number}>): void {
  if (items.length > 10 || items.some(item => !Number.isFinite(item.durationMs) || item.durationMs! < 2000 || item.durationMs! > 45000 || !Number.isFinite(item.size) || item.size! <= 0 || item.size! > MAX_BYTES) || items.reduce((n,item) => n + item.durationMs!, 0) > 45000) {
    reject('REFERENCE_VIDEO_LIMIT', '参考视频最多 10 段，单段 2～45 秒，累计不超过 45 秒；单段文件不能超过 200 MB。');
  }
}

// 子进程不经 shell；限制协议、输出和执行时长，诊断不包含本地路径或媒体正文。
async function command(executable: string, args: string[]): Promise<string> {
  return new Promise((resolve,rejectPromise) => {
    const child = spawn(executable,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output = '', size = 0, stopped = false;
    const fail = (code: string, message: string) => { if (stopped) return; stopped=true; clearTimeout(timer); child.kill(); rejectPromise(Object.assign(new Error(message),{code})); };
    const timer = setTimeout(() => fail('MEDIA_PROCESS_TIMEOUT','本地媒体处理超时，请缩短素材或稍后重试。'),120000); timer.unref();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',(chunk:string) => {size+=Buffer.byteLength(chunk); if(size>1024*1024) fail('MEDIA_DECODE_FAILED','媒体信息超出安全限制。');else output+=chunk;});
    child.stderr.on('data',(chunk:Buffer) => {size+=chunk.length;if(size>2*1024*1024)fail('MEDIA_DECODE_FAILED','媒体文件无法正常解码。');});
    child.once('error',() => fail('MEDIA_TOOL_UNAVAILABLE','无法启动本地媒体工具，请检查安装文件与权限。'));
    child.once('close',code => { if(stopped)return; stopped=true; clearTimeout(timer); if(code===0)resolve(output);else rejectPromise(Object.assign(new Error('媒体解码或转换失败，请确认文件未损坏且编码受支持。'),{code:'MEDIA_DECODE_FAILED'})); });
  });
}
interface Probe { durationMs: number; hasAudio: boolean; type: string; size: number; }
export function parseReferenceProbe(value: unknown, extension: string, size: number, kind: ReferenceImportKind): Probe {
  const raw = value as { format?: {duration?: string}; streams?: Array<{codec_type?:string;codec_name?:string;width?:number;height?:number;avg_frame_rate?:string;duration?:string}> };
  if(!raw || typeof raw !== 'object' || !Array.isArray(raw.streams))reject('MEDIA_DECODE_FAILED','媒体信息无效。');
  const durations = [raw.format?.duration,...raw.streams.map(item=>item.duration)].map(Number).filter(n=>Number.isFinite(n)&&n>0);
  const durationMs = Math.round(Math.max(0,...durations)*1000), hasAudio = raw.streams.some(item=>item.codec_type==='audio');
  if(!durationMs || durationMs>3600000)reject('MEDIA_DURATION_INVALID','源素材必须有有效时长，声音源最长 60 分钟。');
  if(kind==='voiceSource' && durationMs < 2000) reject('MEDIA_DURATION_INVALID','声音源不足 2 秒，请选择更长的本人录音。');
  if(kind==='voiceSource' && !hasAudio)reject('MEDIA_AUDIO_MISSING','该文件没有可用音轨，不能提取本人声音。');
  if(kind==='referenceVideo'){
    const video=raw.streams.find(item=>item.codec_type==='video');
    const [numerator,denominator=1]=(video?.avg_frame_rate||'').split('/').map(Number); const fps=numerator/denominator;
    if(!video || !['h264','hevc'].includes(video.codec_name||'') || !Number.isFinite(fps) || fps<24 || fps>60 || !video.width || !video.height || Math.min(video.width,video.height)<240 || Math.max(video.width,video.height)>4096 || Math.max(video.width/video.height,video.height/video.width)>8)reject('REFERENCE_VIDEO_FORMAT','参考视频须为 H.264/H.265，24～60 fps，单边 240～4096 像素，宽高比不超过 8:1。');
    validateReferenceVideoBatch([{durationMs,size}]);
  }
  return {durationMs,hasAudio,type:TYPES[extension],size};
}
async function inspect(source: string,kind: ReferenceImportKind): Promise<Probe> {
  const ext=path.extname(source).toLowerCase();
  if(!path.isAbsolute(source) || !TYPES[ext] || (kind==='referenceVideo' && !['.mp4','.mov'].includes(ext)) || (kind==='voiceSource' && ext==='.mov'))reject('MEDIA_FORMAT_UNSUPPORTED','声音源支持 WAV、MP3、M4A、MP4；参考视频支持 MP4、MOV。');
  const stat=await fs.lstat(source);
  if(!stat.isFile() || stat.isSymbolicLink() || !stat.size || stat.size>MAX_BYTES)reject('MEDIA_FILE_INVALID','请选择不超过 200 MB 的普通媒体文件，不能使用符号链接。');
  const tools=resolveReferenceMediaTools();
  // 强制使用已允许的封装解析器，拒绝伪装成媒体的网络播放列表。
  const output=await command(tools.ffprobePath,['-v','error','-protocol_whitelist','file,pipe','-f',DEMUXERS[ext],'-show_entries','format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration','-of','json',source]);
  let value:unknown;try{value=JSON.parse(output);}catch{reject('MEDIA_DECODE_FAILED','媒体信息无法解析。');}
  return parseReferenceProbe(value,ext,stat.size,kind);
}
export async function prepareReferenceMedia(source: string,target: string,kind: ReferenceImportKind): Promise<ReferenceImportedMedia> {
  const info=await inspect(source,kind);
  if(kind==='voiceSource'){await fs.copyFile(source,target,constants.COPYFILE_EXCL);return info;}
  const tools=resolveReferenceMediaTools();
  // 常规按 720p 边界缩放；极宽/竖片优先保留至少 240 像素短边，避免转换后反而违反输入限制。
  const scale = "scale=w='min(iw,max(1280,240*iw/ih))':h='min(ih,max(720,240*ih/iw))':force_original_aspect_ratio=decrease:force_divisible_by=2";
  await command(tools.ffmpegPath,['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file,pipe','-f',DEMUXERS[path.extname(source).toLowerCase()],'-i',source,'-map','0:v:0','-map','0:a:0?','-t',(info.durationMs/1000).toFixed(3),'-vf',scale,'-r','30','-c:v','libx264','-preset','veryfast','-crf','23','-maxrate','2M','-bufsize','4M','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k','-map_metadata','-1','-movflags','+faststart','-n',target]);
  return inspect(target,'referenceVideo');
}
export async function extractReferenceVoice(source: string,target: string,startMs: number,endMs: number,nativeAudio = false): Promise<ReferenceImportedMedia> {
  const info=await inspect(source,'voiceSource');validateVoiceRange(info.durationMs,startMs,endMs,nativeAudio);
  const tools=resolveReferenceMediaTools();
  await command(tools.ffmpegPath,['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file,pipe','-f',DEMUXERS[path.extname(source).toLowerCase()],'-i',source,'-ss',(startMs/1000).toFixed(3),'-t',((endMs-startMs)/1000).toFixed(3),'-map','0:a:0','-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-map_metadata','-1','-n',target]);
  const extracted=await inspect(target,'voiceSource');
  if(Math.abs(extracted.durationMs-(endMs-startMs))>100)reject('MEDIA_DURATION_INVALID','音轨长度与选择的片段不符，请重新选择。');
  return extracted;
}