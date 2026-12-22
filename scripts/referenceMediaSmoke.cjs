const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const { verifyReferenceMediaBundle } = require('./referenceMediaBundle.cjs');
const sourceRoot = path.resolve(__dirname, '..');
const toolsRoot = path.resolve(process.argv[2] || path.join(sourceRoot, 'resources/reference-media/win32-x64'));
const modulePath = path.resolve(process.argv[3] || path.join(sourceRoot, 'electron/services/referenceMedia.ts'));
const evidenceRoot = path.resolve(process.argv[4] || path.join(sourceRoot, '../.build-cache/reference-media-real-3.0.1'));
const run = promisify(execFile);
let window;
fs.mkdirSync(evidenceRoot, { recursive: true });
app.setPath('userData', path.join(evidenceRoot, 'user-data'));
app.disableHardwareAcceleration();
const timer = setTimeout(() => fail(new Error('真实媒体验收超时')), 180000);
async function command(executable, args, options = {}) { return run(executable, args, { windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024, ...options }); }
async function probe(ffprobe, file) { const value = await command(ffprobe, ['-v','error','-show_format','-show_streams','-of','json',file]); return JSON.parse(value.stdout); }
async function main() {
  const tooling = verifyReferenceMediaBundle(toolsRoot);
  if (modulePath.endsWith('.ts')) require('tsx/cjs');
  const { exportReferenceVideo } = require(modulePath);
  const ffmpeg = path.join(toolsRoot, 'ffmpeg.exe'), ffprobe = path.join(toolsRoot, 'ffprobe.exe');
  const fixtures = path.join(evidenceRoot, "中文 空格 '引号'"); await fsp.mkdir(fixtures, { recursive: true });
  const video = path.join(fixtures, '原片.mp4'), audio = path.join(fixtures, '确认口播.wav'), image = path.join(fixtures, '场景.png');
  await command(ffmpeg, ['-hide_banner','-v','error','-y','-f','lavfi','-i','color=c=red:s=320x180:r=30:d=1.5','-f','lavfi','-i','sine=frequency=440:sample_rate=16000:duration=1.5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',video]);
  await command(ffmpeg, ['-hide_banner','-v','error','-y','-f','lavfi','-i','sine=frequency=880:sample_rate=16000:duration=1.2','-ac','1','-c:a','pcm_s16le',audio]);
  await command(ffmpeg, ['-hide_banner','-v','error','-y','-f','lavfi','-i','color=c=blue:s=320x180','-frames:v','1','-update','1',image]);
  const output = path.join(fixtures, '实际成片.mp4');
  const result = await exportReferenceVideo({ shots: [{ type:'talk',videoPath:video,audioPath:audio },{ type:'scene',imagePath:image,audioPath:audio }], outputPath:output, ffmpegPath:ffmpeg, ffprobePath:ffprobe, identifier:'reference-media-real-3.0.1' });
  const inspected = await probe(ffprobe, output);
  const videoStream = inspected.streams.find(stream => stream.codec_type === 'video'), audioStream = inspected.streams.find(stream => stream.codec_type === 'audio');
  assert.equal(videoStream.codec_name,'h264'); assert.equal(videoStream.width,1920); assert.equal(videoStream.height,1080);
  assert.equal(audioStream.codec_name,'aac'); assert.equal(Number(audioStream.sample_rate),48000); assert.equal(audioStream.channels,2);
  assert.ok(Math.abs(Number(inspected.format.duration)-result.durationSec) < 0.15); assert.ok(result.durationSec >= 2.7, '不能截短较长的原视频'); assert.equal(result.shotCount,2);
  assert.equal(inspected.format.tags.comment,'reference-media-real-3.0.1');
  // 原片为 440 Hz，确认音轨为 880 Hz；解码成 PCM 后统计过零率，验证不是保留旧音轨。
  const pcm = (await command(ffmpeg,['-v','error','-i',output,'-t','0.5','-map','0:a:0','-f','s16le','-ac','1','-ar','8000','pipe:1'],{encoding:'buffer'})).stdout;
  let crossings=0; const start=800,end=Math.min(3200,Math.floor(pcm.length/2));
  for(let i=start+1;i<end;i++){const a=pcm.readInt16LE((i-1)*2),b=pcm.readInt16LE(i*2);if((a<0 && b>=0)||(a>=0 && b<0))crossings++;}
  const frequency=crossings*8000/(2*(end-start));assert.ok(frequency>800 && frequency<950,'确认音轨未正确替换：'+frequency);
  const pixels=(await command(ffmpeg,['-v','error','-ss','0.2','-i',output,'-frames:v','1','-vf','crop=400:90:0:0','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer'})).stdout;
  let whitePixels=0;for(let i=0;i<pixels.length;i+=3)if(pixels[i]>210 && pixels[i+1]>210 && pixels[i+2]>210)whitePixels++;assert.ok(whitePixels>40,'AI 角标未出现在纯色测试画面');
  await app.whenReady();session.defaultSession.webRequest.onBeforeRequest({urls:['*://*/*']},(_details,done)=>done({cancel:true}));
  const html=path.join(fixtures,'preview.html');await fsp.writeFile(html,'<!doctype html><meta charset=utf-8><style>body{margin:0;background:#111}video{width:100%;height:100vh}</style><video id=preview src="实际成片.mp4" controls muted></video>');
  window=new BrowserWindow({show:false,width:960,height:540,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});await window.loadFile(html);
  const playback=await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const v=document.querySelector('video');const timer=setTimeout(()=>reject(new Error('MP4解码播放超时')),15000);const play=async()=>{try{await v.play();const clock=setInterval(()=>{if(v.currentTime<=0)return;clearInterval(clock);v.pause();clearTimeout(timer);resolve({readyState:v.readyState,width:v.videoWidth,height:v.videoHeight,played:v.currentTime>0,error:v.error?.message||''})},50)}catch(e){reject(e)}};if(v.readyState>=2)play();else v.addEventListener('loadeddata',play,{once:true});v.addEventListener('error',()=>reject(new Error(v.error?.message||'视频错误')),{once:true})})`,true);
  assert.ok(playback.played && !playback.error, JSON.stringify(playback));await fsp.writeFile(path.join(evidenceRoot,'playback.png'),(await window.webContents.capturePage()).toPNG());
  const evidence={success:true,modulePath,toolsRoot,tooling,outputPath:output,bytes:(await fsp.stat(output)).size,durationSec:Number(inspected.format.duration),video:{codec:videoStream.codec_name,width:videoStream.width,height:videoStream.height},audio:{codec:audioStream.codec_name,sampleRate:Number(audioStream.sample_rate),channels:audioStream.channels,replacementFrequencyHz:frequency},whitePixels,playback,externalPaidCalls:0,realPersonMaterials:false};
  await fsp.writeFile(path.join(evidenceRoot,'evidence.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence,null,2));clearTimeout(timer);window.close();app.quit();
}
function fail(error){try{fs.writeFileSync(path.join(evidenceRoot,'failure.log'),error.stack||String(error));}catch{}console.error(error);clearTimeout(timer);window?.close();app.exit(1);}
main().catch(fail);