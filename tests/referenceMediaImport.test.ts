import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { parseReferenceProbe, validateReferenceVideoBatch, validateVoiceRange, prepareReferenceMedia, extractReferenceVoice } from '../electron/services/referenceMediaImport';
import { resolveReferenceMediaTools } from '../electron/services/referenceMedia';
import { validateReferenceVideoDataUrls } from '../electron/services/referenceVideoUpload';

const video = (patch: object = {}, duration = '10') => ({format:{duration},streams:[{codec_type:'video',codec_name:'h264',width:640,height:480,avg_frame_rate:'30/1',...patch}]});
test('解析合法MP4参考视频元信息，无音轨也可作画面参考',() => {const result=parseReferenceProbe(video(),'.mp4',1024,'referenceVideo');assert.equal(result.durationMs,10000);assert.equal(result.hasAudio,false);assert.equal(result.type,'video/mp4');});
test('无音轨视频不能用作声音源',() => {assert.throws(() => parseReferenceProbe(video(),'.mp4',1024,'voiceSource'),(e:any) => e.code==='MEDIA_AUDIO_MISSING');});
test('损坏或无效媒体信息明确拒绝',() => {for(const value of [null,{},'text',{streams:[]},{streams:[],format:{duration:'NaN'}}])assert.throws(() => parseReferenceProbe(value,'.mp4',1024,'referenceVideo'));});
test('拒绝超长声音源，未知时长不猜测',() => {assert.throws(() => parseReferenceProbe({format:{duration:'3601'},streams:[{codec_type:'audio'}]},'.wav',100,'voiceSource'),(e:any) => e.code==='MEDIA_DURATION_INVALID');});
test('校验视频编码、帧率、宽高和比例边界',() => {for(const patch of [{codec_name:'vp9'},{avg_frame_rate:'0/0'},{avg_frame_rate:'23/1'},{avg_frame_rate:'61/1'},{width:239},{height:4097},{width:3000,height:240}])assert.throws(() => parseReferenceProbe(video(patch),'.mp4',10,'referenceVideo'));assert.doesNotThrow(() => parseReferenceProbe(video({codec_name:'hevc',avg_frame_rate:'24000/1000'}),'.mov',10,'referenceVideo'));});
test('参考视频时长、数量、大小和累计上限均校验',() => {for(const items of [[{durationMs:1999,size:1}],[{durationMs:45001,size:1}],[{durationMs:2000,size:0}],[{durationMs:2000,size:201*1024*1024}],[{durationMs:23000,size:1},{durationMs:23000,size:1}],Array.from({length:11},() => ({durationMs:2000,size:1}))])assert.throws(() => validateReferenceVideoBatch(items));assert.doesNotThrow(() => validateReferenceVideoBatch([{durationMs:45000,size:200*1024*1024}]));assert.doesNotThrow(() => validateReferenceVideoBatch([]));});
test('裁剪仅接受有限整数毫秒且在源素材内，5秒和60秒边界可用',() => {assert.deepEqual(validateVoiceRange(70000,10000,70000),{startMs:10000,endMs:70000});assert.doesNotThrow(() => validateVoiceRange(5000,0,5000));for(const [start,end] of [[0,4999],[0,60001],[-1,6000],[0,Infinity],[0,NaN],[0.1,6000],[6000,5000],['0',6000]])assert.throws(() => validateVoiceRange(70000,start,end));});
test('临时上传只接受受限MP4数据，不接受任意远程地址或伪造类型',() => {for(const value of [null,{},['https://example.test/a.mp4'],['data:audio/wav;base64,AAAA'],['data:video/mp4;base64,A'],Array(11).fill('data:video/mp4;base64,AAAA')])assert.throws(() => validateReferenceVideoDataUrls(value));assert.deepEqual(validateReferenceVideoDataUrls(undefined),[]);assert.deepEqual(validateReferenceVideoDataUrls(['data:video/mp4;base64,AAAA']),['data:video/mp4;base64,AAAA']);});

async function run(file:string,args:string[]) {await new Promise<void>((resolve,reject) => {const child=spawn(file,args,{windowsHide:true,stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',chunk => {error+=chunk.toString();});child.once('error',reject);child.once('close',code => code===0 ? resolve() : reject(Error(error)));});}
test('真实本地FFmpeg闭环：MP4提音、裁剪、PCM WAV及独立参考视频转换',async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'media-import-real-'));t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const tools=resolveReferenceMediaTools(), input=path.join(directory,'synthetic.mp4');
  await run(tools.ffmpegPath,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=320x240:r=30:d=6','-f','lavfi','-i','sine=frequency=440:sample_rate=44100:duration=6','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-shortest','-y',input]);
  const original=await fs.readFile(input);const staged=path.join(directory,'source.mp4');
  const source=await prepareReferenceMedia(input,staged,'voiceSource');assert.equal(source.type,'video/mp4');assert.ok(source.hasAudio);assert.deepEqual(await fs.readFile(staged),original);
  const nativeSample=await extractReferenceVoice(staged,path.join(directory,'native-sample.wav'),1000,3000,true);assert.equal(nativeSample.durationMs,2000);
  const wav=path.join(directory,'sample.wav');const sample=await extractReferenceVoice(staged,wav,1000,6000);assert.equal(sample.durationMs,5000);
  const bytes=await fs.readFile(wav);assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.equal(bytes.readUInt16LE(20),1);assert.equal(bytes.readUInt16LE(22),1);assert.equal(bytes.readUInt32LE(24),16000);assert.equal(bytes.readUInt16LE(34),16);
  const reference=await prepareReferenceMedia(input,path.join(directory,'reference.mp4'),'referenceVideo');assert.equal(reference.type,'video/mp4');assert.ok(reference.durationMs >= 5900 && reference.durationMs <= 6100);assert.ok(reference.hasAudio);
  const m4a=path.join(directory,'source.m4a'), mp3=path.join(directory,'source.mp3');await run(tools.ffmpegPath,['-loglevel','error','-i',input,'-vn','-c:a','aac',m4a]);await run(tools.ffmpegPath,['-loglevel','error','-i',input,'-vn','-c:a','libmp3lame',mp3]);
  for(const source of [m4a,mp3,wav]){const target=path.join(directory,path.basename(source)+'.copy'+path.extname(source));const result=await prepareReferenceMedia(source,target,'voiceSource');assert.ok(result.hasAudio);}
  await assert.rejects(prepareReferenceMedia(input,path.join(directory,'exists.mp4'),'voiceSource').then(() => prepareReferenceMedia(input,path.join(directory,'exists.mp4'),'voiceSource')));
  const silent=path.join(directory,'silent.mp4');await run(tools.ffmpegPath,['-loglevel','error','-i',input,'-an','-c:v','copy',silent]);await assert.rejects(prepareReferenceMedia(silent,path.join(directory,'silent-source.mp4'),'voiceSource'),(e:any) => e.code==='MEDIA_AUDIO_MISSING');
  const broken=path.join(directory,'broken.mp4');await fs.writeFile(broken,'not a video');await assert.rejects(prepareReferenceMedia(broken,path.join(directory,'broken-copy.mp4'),'voiceSource'),(e:any) => e.code==='MEDIA_DECODE_FAILED');
  await assert.rejects(prepareReferenceMedia(input,path.join(directory,'unused.mov'),'referenceVideo').then(() => prepareReferenceMedia('relative.mp4',path.join(directory,'bad.mp4'),'voiceSource')));
  const wide=path.join(directory,'wide.mp4');await run(tools.ffmpegPath,['-loglevel','error','-f','lavfi','-i','color=c=blue:s=1920x240:r=30:d=2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',wide]);
  const wideResult=await prepareReferenceMedia(wide,path.join(directory,'wide-normalized.mp4'),'referenceVideo');assert.equal(wideResult.durationMs,2000,'合法8:1视频转换后仍须满足最小短边');
  assert.deepEqual(await fs.readFile(input),original,'用户原始文件不可修改');
});