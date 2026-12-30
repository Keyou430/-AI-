import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveReferenceMediaTools } from './referenceMedia';
import type { ReferenceAspectRatio } from '../../src/types/referenceProject';
import type { CompleteCaption } from './referenceCompleteWorkflow';

export async function runReferenceMediaCapture(executable: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve,reject)=>{
    const child=spawn(executable,args,{cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',finished=false;
    const timer=setTimeout(()=>{child.kill();finish(new Error('本地媒体处理超时'));},180000);
    const finish=(error?:Error)=>{if(finished)return;finished=true;clearTimeout(timer);if(error)reject(error);else resolve(stdout+stderr);};
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>4*1024*1024){child.kill();finish(new Error('媒体探测输出超限'));}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-65536);});
    child.once('error',error=>finish(error));child.once('close',code=>finish(code===0?undefined:new Error(path.basename(executable)+'本地媒体处理失败，请检查素材、磁盘空间和字幕能力。')));
  });
}
async function regularFile(filePath:string,maxBytes:number):Promise<void>{
  if(!path.isAbsolute(filePath))throw new Error('媒体路径必须为绝对路径');
  const st=await fs.lstat(filePath);if(!st.isFile()||st.isSymbolicLink()||st.size<=0||st.size>maxBytes)throw new Error('媒体必须是大小有效的本地普通文件');
}
export async function resolveReferenceSubtitleFont():Promise<{path:string;name:string}>{
  const tools=resolveReferenceMediaTools();
  const bundled=path.join(path.dirname(tools.ffmpegPath),'subtitle-font.ttf');
  const fonts=[{path:bundled,name:'Noto Sans CJK SC'},
    ...(process.platform==='win32'?[{path:path.join(process.env.WINDIR||'C:/Windows','Fonts','msyh.ttc'),name:'Microsoft YaHei'},{path:path.join(process.env.WINDIR||'C:/Windows','Fonts','simhei.ttf'),name:'SimHei'}]:[]),
    {path:'/System/Library/Fonts/PingFang.ttc',name:'PingFang SC'},
    {path:'/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',name:'Noto Sans CJK SC'}];
  for(const font of fonts)try{await regularFile(font.path,64*1024*1024);return font;}catch{/* 按固定候选查找，不把未知拉丁字体冒充中文字库。 */}
  throw Object.assign(new Error('缺少可用中文字库，未生成无字幕成片；请安装中文字体或提供获许可的随包subtitle-font.ttf'),{code:'SUBTITLE_FONT_MISSING'});
}
export async function preflightReferenceCompleteMedia():Promise<void>{
  const tools=resolveReferenceMediaTools();await resolveReferenceSubtitleFont();
  const filters=await runReferenceMediaCapture(tools.ffmpegPath,['-hide_banner','-filters']);
  if(!/\bsubtitles\b/.test(filters))throw Object.assign(new Error('本机FFmpeg缺少subtitles/libass能力，未提交收费生成'),{code:'SUBTITLE_FILTER_MISSING'});
  await runReferenceMediaCapture(tools.ffprobePath,['-version']);
}
export async function probeReferenceAudioDuration(filePath:string):Promise<number>{
  await regularFile(filePath,50*1024*1024);const tools=resolveReferenceMediaTools();
  const result=JSON.parse(await runReferenceMediaCapture(tools.ffprobePath,['-v','error','-select_streams','a:0','-show_entries','format=duration:stream=codec_type,duration','-of','json','--',filePath]));
  if(!result.streams?.some((s:{codec_type:string})=>s.codec_type==='audio'))throw new Error('合成语音没有有效音轨');
  const duration=Number(result.streams?.[0]?.duration||result.format?.duration);
  if(!Number.isFinite(duration)||duration<=0)throw new Error('无法测量合成语音的真实时长');return duration;
}
export async function prepareReferenceMasterFrame(sourcePath:string,outputPath:string,aspectRatio:ReferenceAspectRatio):Promise<void>{
  if(aspectRatio!=='9:16'&&aspectRatio!=='16:9')throw new Error('母版比例无效');
  await regularFile(sourcePath,20*1024*1024);if(!path.isAbsolute(outputPath)||path.resolve(sourcePath)===path.resolve(outputPath))throw new Error('母版输出位置无效');
  const tools=resolveReferenceMediaTools();await fs.mkdir(path.dirname(outputPath),{recursive:true});
  const width=aspectRatio==='9:16'?720:1280,height=aspectRatio==='9:16'?1280:720;
  const filter='scale='+width+':'+height+':force_original_aspect_ratio=decrease,pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2:color=black,setsar=1';
  await runReferenceMediaCapture(tools.ffmpegPath,['-hide_banner','-loglevel','error','-nostdin','-y','-protocol_whitelist','file,pipe','-i',sourcePath,'-frames:v','1','-vf',filter,'-update','1',outputPath]);
  await regularFile(outputPath,20*1024*1024);
}
function timestamp(seconds:number):string{const ms=Math.round(seconds*1000),h=Math.floor(ms/3600000),m=Math.floor(ms/60000)%60,s=Math.floor(ms/1000)%60;return [h,m,s].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');}
export function buildReferenceSrt(captions:CompleteCaption[]):string{
  if(!Array.isArray(captions)||!captions.length||captions.length>200)throw new Error('字幕数量须为1～200条');
  let previousEnd=0;return captions.map((c,index)=>{
    if(!Number.isFinite(c.startSec)||!Number.isFinite(c.endSec)||c.startSec<previousEnd-0.000001||c.startSec<0||c.endSec<=c.startSec||c.endSec>3600)throw new Error('字幕时间轴无效或重叠');
    previousEnd=c.endSec;if(typeof c.text!=='string'||!c.text.trim()||Array.from(c.text).length>120)throw new Error('字幕内容长度无效');
    // libass支持覆盖标签和转义。将控制符、反斜杠及标签括号转为普通可见文本，避免把台词作为指令执行。
    const safe=c.text.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\\/g,'＼').replace(/\{/g,'｛').replace(/\}/g,'｝').replace(/</g,'＜').replace(/>/g,'＞').trim();
    const chars=Array.from(safe);if(chars.length>36)throw new Error('单条字幕超过两行，请按短句重新规划');
    const lines=chars.length>18?[chars.slice(0,18).join(''),chars.slice(18).join('')]:[safe];
    return String(index+1)+'\n'+timestamp(c.startSec)+' --> '+timestamp(c.endSec)+'\n'+lines.join('\n')+'\n';
  }).join('\n');
}

/** ASS显式指定输出画布，避免SRT默认288高坐标系把字体放大数倍。 */
export function buildReferenceAss(captions:CompleteCaption[],ratio:ReferenceAspectRatio,fontName:string):string{
  buildReferenceSrt(captions);if(!/^[A-Za-z0-9 .-]+$/.test(fontName))throw new Error('字幕字体名称无效');
  const vertical=ratio==='9:16',width=vertical?1080:1920,height=vertical?1920:1080;
  const clock=(n:number)=>{const cs=Math.round(n*100);return Math.floor(cs/360000)+':'+String(Math.floor(cs/6000)%60).padStart(2,'0')+':'+String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');};
  const header=['[Script Info]','ScriptType: v4.00+','PlayResX: '+width,'PlayResY: '+height,'WrapStyle: 2','','[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding','Style: Default,'+fontName+','+(vertical?48:44)+',&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,90,90,'+(vertical?180:90)+',1','','[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'];
  const events=captions.map(c=>{const chars=Array.from(c.text.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\\/g,'＼').replace(/\{/g,'｛').replace(/\}/g,'｝').replace(/</g,'＜').replace(/>/g,'＞').trim());const body=chars.length>18?chars.slice(0,18).join('')+'\\N'+chars.slice(18).join(''):chars.join('');return 'Dialogue: 0,'+clock(c.startSec)+','+clock(c.endSec)+',Default,,0,0,0,,'+body;});
  return header.concat(events).join('\n')+'\n';
}
