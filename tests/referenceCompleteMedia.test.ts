import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {buildReferenceSrt,buildReferenceAss,runReferenceMediaCapture,probeReferenceAudioDuration,prepareReferenceMasterFrame} from '../electron/services/referenceProjectMedia';
import {exportReferenceVideo} from '../electron/services/referenceMedia';
const cues=[{text:'中文字幕第一句',startSec:0,endSec:2.5},{text:'第二句不是平均分配时间',startSec:2.5,endSec:6.75}];
test('SRT使用音轨绝对时间轴并正确处理小时进位',()=>{const srt=buildReferenceSrt(cues);assert.match(srt,/00:00:02,500 --> 00:00:06,750/);assert.ok(srt.includes('\n'));assert.match(buildReferenceSrt([{text:'结束',startSec:3598,endSec:3600}]),/01:00:00,000/);});
test('字幕拒绝时间重叠和非法数值，不执行ASS、HTML和换行注入',()=>{
 for(const invalid of [[{text:'a',startSec:0,endSec:NaN}],[{text:'a',startSec:-1,endSec:1}],[{text:'a',startSec:0,endSec:2},{text:'b',startSec:1,endSec:3}],[{text:'字'.repeat(37),startSec:0,endSec:2}]])assert.throws(()=>buildReferenceSrt(invalid));
 const ass=buildReferenceAss([{text:'{\\pos(0,0)}<b>字幕</b>',startSec:0,endSec:2}],'9:16','Microsoft YaHei');
 assert.ok(ass.includes('PlayResX: 1080'));assert.ok(ass.includes('PlayResY: 1920'));assert.equal(ass.includes('{\\pos'),false);assert.equal(ass.includes('<b>'),false);
 assert.throws(()=>buildReferenceAss(cues,'9:16','bad,Injected'));
});
test('两行字幕在显式ASS画布中保持字号，不受SRT默认画布缩放',()=>{const ass=buildReferenceAss([{text:'字'.repeat(36),startSec:0,endSec:4}],'9:16','Microsoft YaHei');assert.match(ass,/Microsoft YaHei,48,/);assert.ok(ass.includes('\\N'));});
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),"complete-media-中文'-"));const audio=path.join(root,'a.wav'),video=path.join(root,'v.mp4'),font=path.join(root,'font.ttf');for(const file of [audio,video,font])await fs.writeFile(file,'fixture');const calls:string[][]=[];let videoDuration=6.75;return {root,audio,video,font,calls,setShort:()=>{videoDuration=3;},run:async(_exe:string,args:string[])=>{calls.push(args);await fs.writeFile(args[args.length-1],'rendered');},probe:async(_exe:string,file:string)=>({durationSec:file===audio?6.75:videoDuration,hasVideo:file===video,hasAudio:file===audio}),close:()=>fs.rm(root,{recursive:true,force:true})};}
test('竖屏、字幕和音轨约束进入真实导出参数，路径不拼进字幕滤镜',async()=>{const f=await fixture();try{
 const output=path.join(f.root,'complete.mp4');await exportReferenceVideo({shots:[{type:'talk',videoPath:f.video,audioPath:f.audio}],outputPath:output,aspectRatio:'9:16',strictAudio:true,subtitles:cues},{run:f.run,probe:f.probe,subtitleFont:{path:f.font,name:'Microsoft YaHei'}});
 assert.ok(f.calls[0].some(x=>x.includes('scale=1080:1920')));assert.equal(f.calls[0].includes('apad'),false);const last=f.calls[f.calls.length-1];assert.ok(last.includes('1080x1920'));assert.ok(last.includes('1:a:0'));assert.ok(f.calls.some(c=>c.includes('pcm_s16le')));assert.ok(last.some(x=>x.includes('subtitles=filename=captions.ass:fontsdir=fonts')));assert.equal(last.some(x=>x.includes(f.root+':')),false);assert.equal(await fs.readFile(output,'utf8'),'rendered');
}finally{await f.close();}});
test('视频明显短于语音时不输出伪完整视频',async()=>{const f=await fixture();try{f.setShort();await assert.rejects(exportReferenceVideo({shots:[{type:'talk',videoPath:f.video,audioPath:f.audio}],outputPath:path.join(f.root,'bad.mp4'),strictAudio:true},{run:f.run,probe:f.probe}),/短于/);assert.equal(f.calls.length,0);}finally{await f.close();}});
test('字幕结束时间与真实音频不一致时拒绝导出',async()=>{const f=await fixture();try{await assert.rejects(exportReferenceVideo({shots:[{type:'talk',videoPath:f.video,audioPath:f.audio}],outputPath:path.join(f.root,'bad.mp4'),strictAudio:true,subtitles:[{text:'错位',startSec:0,endSec:2}]},{run:f.run,probe:f.probe,subtitleFont:{path:f.font,name:'Microsoft YaHei'}}),/不匹配/);}finally{await f.close();}});

test('本地媒体进程捕获输出，失败或输出超限均明确拒绝',async()=>{assert.equal(await runReferenceMediaCapture(process.execPath,['-e',"process.stdout.write('out');process.stderr.write('err');"]),'outerr');await assert.rejects(runReferenceMediaCapture(process.execPath,['-e','process.exit(3)']),/本地媒体处理失败/);await assert.rejects(runReferenceMediaCapture(path.join(os.tmpdir(),'nonexistent-complete-media-binary.exe'),[]));await assert.rejects(runReferenceMediaCapture(process.execPath,['-e',"process.stdout.write('x'.repeat(5*1024*1024))"]),/输出超限/);});
test('时长探测和母版准备拒绝相对路径、空文件和源文件覆盖',async()=>{const f=await fixture();try{await assert.rejects(probeReferenceAudioDuration('relative.wav'),/绝对路径/);await assert.rejects(probeReferenceAudioDuration(f.root),/普通文件/);const empty=path.join(f.root,'empty.wav');await fs.writeFile(empty,'');await assert.rejects(probeReferenceAudioDuration(empty),/普通文件/);await assert.rejects(prepareReferenceMasterFrame(f.audio,f.audio,'9:16'),/输出位置/);await assert.rejects(prepareReferenceMasterFrame(f.audio,'relative.png','9:16'),/输出位置/);await assert.rejects(prepareReferenceMasterFrame(f.audio,path.join(f.root,'master.png'),'square' as '9:16'),/比例无效/);}finally{await f.close();}});
test('字幕数量、空内容和超过一小时的时间轴不能进入成片',()=>{for(const invalid of [[],Array.from({length:201},()=>({text:'字',startSec:0,endSec:1})),[{text:' ',startSec:0,endSec:1}],[{text:'字',startSec:0,endSec:3601}]])assert.throws(()=>buildReferenceSrt(invalid));});
