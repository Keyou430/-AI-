// Run with: npx electron scripts/referenceUserFlowSmoke.cjs
// 本脚本只验证本地界面与本地 bridge 契约。云端供应商、真实配置、麦克风和模型均不访问。
const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const sourceRoot = path.resolve(__dirname, '..');
const evidenceRoot = path.resolve(process.env.REFERENCE_USER_FLOW_EVIDENCE_DIR || path.join(sourceRoot, '..', '.build-cache', 'reference-user-flow-smoke'));
const harnessRoot = path.join(evidenceRoot, 'harness');
const distRoot = path.join(evidenceRoot, 'dist');
const dataRoot = path.join(evidenceRoot, `data-${randomUUID()}`);
const ownerId = 'reference-user-flow-smoke';
const mediaToolsRoot = path.resolve(process.env.REFERENCE_MEDIA_SMOKE_TOOLS || path.join(sourceRoot, 'resources/reference-media/win32-x64'));
const { verifyReferenceMediaBundle } = require('./referenceMediaBundle.cjs');
const sampleWavPath = path.join(sourceRoot, 'web-preview', 'public', 'audio', 'hello.wav');
const sampleWav = fs.existsSync(sampleWavPath) ? fs.readFileSync(sampleWavPath) : Buffer.alloc(0);
const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

let window;
let bridge;
let tooling;
let completed = false;
let timer;
let requests = [];
let ipcCalls = [];
let cloudCalls = [];
let exportCalls = [];
const remoteConsent = { portrait: false, voice: false };
let readinessScenario = 'offline';
let videoSampleDataUrl = '';
let frameSampleDataUrl = '';
let mediaSample = { supported: false, mimeType: '', bytes: 0, note: '未生成浏览器媒体样例' };

function writeFile(file, content, encoding = 'utf8') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, encoding);
}

function dataUrl(mime, bytes) {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

function fixtureHistory() {
  return {
    id: 'history-smoke',
    scriptId: 'history-smoke',
    title: '本人出镜验收样例',
    rawGeneratedScript: '历史脚本文案原文：你好，这是历史版本。',
    parsedStructure: { shots: [{ shotNumber: 1, title: '历史镜头', scene: 'office', audioContent: '历史镜头台词原文。' }] },
    snapshots: [{ id: 'snapshot-smoke', title: '历史快照', parsedStructure: { shots: [{ shotNumber: 1, title: '快照镜头', scene: 'office', audioContent: '快照台词原文。' }] } }],
  };
}

function mockCloud(_owner, request) {
  cloudCalls.push(structuredClone(request));
  if (request.op === 'capabilities' && readinessScenario === 'offline') throw new Error('本地运行器检查失败（模拟），请检查客户端配置。');
  if (request.op === 'capabilities' && readinessScenario === 'media') return { providers: { cosyvoice: true, wan: true }, frameGeneration: true, mediaHost: false };
  switch (request.op) {
    case 'capabilities':
      return { success: true, data: { providers: { cosyvoice: true, wan: true }, mediaHost: true, frameGeneration: true, videoRiskRequired: true, referenceVideoSupported:true, models: { voice: 'fixture-voice', frame: 'fixture-frame', video: 'fixture-happywan' }, warnings: ['验收样例：模拟供应商，不代表模型效果'] } };
    case 'consent.get':
      return { success: true, data: { portrait: { granted: remoteConsent.portrait }, voice: { granted: remoteConsent.voice } } };
    case 'consent.set': {
      const scope = request.scope === 'portrait' || request.scope === 'voice' ? request.scope : undefined;
      if (!scope) throw new Error(`unexpected consent scope: ${request.scope}`);
      remoteConsent[scope] = request.granted === true;
      return { success: true, data: { consent: { granted: remoteConsent[scope], updatedAt: '2026-12-22T00:00:00.000Z' } } };
    }
    case 'voice.enroll':
      return { success: true, data: { voiceId: 'fixture-voice-id', status:'ready' } };
    case 'voice.preview':
      return { success: true, data: { asset: dataUrl('audio/wav', sampleWav) } };
    case 'shot.audio':
      return { success: true, data: { assetId: 'fixture-audio-id', content: dataUrl('audio/wav', sampleWav) } };
    case 'shot.frame':
      return { success: true, data: { assetId: 'fixture-frame-id', content: frameSampleDataUrl || dataUrl('image/png', samplePng) } };
    case 'shot.submit':
      return { success: true, data: { shotId: `fixture-job-${request.requestId}` } };
    case 'shot.poll':
      if (!videoSampleDataUrl) throw new Error('浏览器未生成真实 WebM 样例，拒绝伪造视频成功');
      return { success: true, data: { status: 'succeeded', assetId: 'fixture-video-id' } };
    case 'asset.get':
      return { success: true, data: { content: videoSampleDataUrl } };
    default:
      throw new Error(`unexpected simulated provider op: ${request.op}`);
  }
}

async function installBridge() {
  require('tsx/cjs');
  const { createReferenceDesktopBridge } = require(path.join(sourceRoot, 'electron/services/referenceDesktopBridge.ts'));
  const { exportReferenceVideo } = require(path.join(sourceRoot, 'electron/services/referenceMedia.ts'));
  const { prepareReferenceMedia, extractReferenceVoice } = require(path.join(sourceRoot, 'electron/services/referenceMediaImport.ts'));
  process.env.REFERENCE_MEDIA_FFMPEG_PATH = path.join(mediaToolsRoot,'ffmpeg.exe');
  process.env.REFERENCE_MEDIA_FFPROBE_PATH = path.join(mediaToolsRoot,'ffprobe.exe');
  const syntheticPath = path.join(evidenceRoot,'synthetic-reference.mp4');
  const made = require('node:child_process').spawnSync(process.env.REFERENCE_MEDIA_FFMPEG_PATH,['-loglevel','error','-f','lavfi','-i','color=c=blue:s=320x240:r=30:d=6','-f','lavfi','-i','sine=frequency=440:duration=6','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-shortest','-y',syntheticPath],{windowsHide:true});
  assert.equal(made.status,0,'生成合成本地素材失败');
  bridge = createReferenceDesktopBridge({
    root: path.join(dataRoot, 'reference-video-v3'),
    listHistory: async () => [fixtureHistory()],
    getHistory: async (_owner, id) => id === 'history-smoke' ? fixtureHistory() : undefined,
    cloud: mockCloud,
    media: {choose:async () => [syntheticPath],prepare:prepareReferenceMedia,extractVoice:extractReferenceVoice},
    chooseExport: async (_owner, project) => path.join(evidenceRoot, 'exports', `REFERENCE_REAL-${project.id}-${project.shots.length}.mp4`),
    exportVideo: async (shots, outputPath) => {
      exportCalls.push({ outputPath, shots: structuredClone(shots), simulated: false });
      const result = await exportReferenceVideo({ shots, outputPath, ffmpegPath: path.join(mediaToolsRoot, 'ffmpeg.exe'), ffprobePath: path.join(mediaToolsRoot, 'ffprobe.exe') });
      return { outputPath: result.outputPath };
    },
    assertCurrent: async () => undefined,
    id: (() => { let n = 0; return () => `fixture-${++n}`; })(),
  });
  ipcMain.handle('reference-user-flow-smoke:action', async (_event, request) => {
    ipcCalls.push(structuredClone(request));
    return bridge.run(ownerId, request);
  });
  ipcMain.handle('reference-user-flow-smoke:media', (_event, payload) => {
    if (payload?.dataUrl) videoSampleDataUrl = payload.dataUrl;
    if (payload?.frameDataUrl) frameSampleDataUrl = payload.frameDataUrl;
    mediaSample = { supported: Boolean(payload?.supported), mimeType: payload?.mimeType || '', bytes: Number(payload?.bytes || 0), note: payload?.note || '' };
    return { success: true };
  });
}

function createPreload() {
  const preload = path.join(evidenceRoot, 'preload.cjs');
  writeFile(preload, `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
  referenceVideo: request => ipcRenderer.invoke('reference-user-flow-smoke:action', request),
  __smokeCallCount: () => ipcRenderer.invoke('reference-user-flow-smoke:call-count'),
  __smokeCalls: () => ipcRenderer.invoke('reference-user-flow-smoke:calls'),
  __smokeWavBase64: '${sampleWav.toString('base64')}',
  reportRuntimeError: payload => ipcRenderer.invoke('reference-user-flow-smoke:runtime-error', payload).catch(() => ({ success: true })),
  __smokeSetMedia: payload => ipcRenderer.invoke('reference-user-flow-smoke:media', payload),
});
`);
  ipcMain.handle('reference-user-flow-smoke:runtime-error', (_event, payload) => ({ success: true, payload }));
  ipcMain.handle('reference-user-flow-smoke:call-count', () => ipcCalls.length);
  ipcMain.handle('reference-user-flow-smoke:calls', () => ipcCalls.map(call => ({ op: call.op, costConfirmed: call.costConfirmed, riskConfirmed: call.riskConfirmed, ...(call.op === 'voice.preview' ? { text: call.text } : {}) })));
  return preload;
}

async function buildHarness() {
  // 只清理已验证的构建子目录，不能删除 Electron 正在使用的 userData。
  for (const target of [harnessRoot, distRoot]) {
    if (path.dirname(path.resolve(target)) !== evidenceRoot) throw new Error('验收构建目录越界');
    await fsp.rm(target, { recursive: true, force: true });
  }
  fs.mkdirSync(harnessRoot, { recursive: true });
  const rel = file => path.relative(harnessRoot, file).replaceAll('\\', '/');
  writeFile(path.join(harnessRoot, 'entry.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReferenceVideoView } from '${rel(path.join(sourceRoot, 'src/views/ReferenceVideoView.tsx'))}';
import '${rel(path.join(sourceRoot, 'src/index.css'))}';
createRoot(document.getElementById('root')).render(<ReferenceVideoView />);
`);
  writeFile(path.join(harnessRoot, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8"><title>Reference user flow smoke</title></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
  const { build } = await import('vite');
  await build({
    root: harnessRoot,
    configFile: path.join(sourceRoot, 'vite.config.ts'),
    base: './',
    resolve: { alias: { react: path.dirname(require.resolve('react/package.json')), 'react-dom': path.dirname(require.resolve('react-dom/package.json')) } },
    css: { postcss: sourceRoot },
    build: { outDir: distRoot, emptyOutDir: true, sourcemap: false },
  });
}

function pageCode() {
  return `(${browserFlow.toString()})()`;
}

async function browserFlow() {
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  const buttons = (scope=document) => [...scope.querySelectorAll('button')].filter(el=>el.getClientRects().length);
  const findButton = (name,scope=document) => buttons(scope).find(el=>(el.textContent||'').trim()===name);
  const waitFor = async (check,name,timeout=8000) => { const at=Date.now(); while(Date.now()-at<timeout) { if(check()) return; await sleep(60); } throw new Error('等待超时: '+name+' / '+document.body.innerText.slice(-1000)); };
  const assert = (ok,message) => { if(!ok) throw new Error(message); };
  const idle = () => waitFor(()=>findButton('刷新') && !findButton('刷新').disabled,'界面空闲',45000);
  const click = async (name,scope=document) => { const el=findButton(name,scope); assert(el && !el.disabled,'按钮不存在或禁用: '+name); el.click(); await sleep(100); await idle(); };
  const calls = () => window.electronAPI.__smokeCalls();
  const image = name => [...document.querySelectorAll('img')].find(el=>el.alt===name);
  const setValue = (el,value) => { assert(el,'缺少表单元素'); const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); };
  const canvas=document.createElement('canvas'); canvas.width=320; canvas.height=180; const paint=canvas.getContext('2d'); paint.fillStyle='#243746'; paint.fillRect(0,0,320,180); paint.fillStyle='#fff'; paint.font='20px sans-serif'; paint.fillText('LOCAL TEST SAMPLE',32,90);
  const frameDataUrl=canvas.toDataURL('image/png');
  assert(typeof MediaRecorder!=='undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=vp8'),'无法生成真实本地WebM样例');
  const stream=canvas.captureStream(12), recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}), chunks=[]; recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);}; const stopped=new Promise(resolve=>recorder.onstop=resolve); recorder.start(); await sleep(700); recorder.stop(); await stopped; stream.getTracks().forEach(track=>track.stop());
  const blob=new Blob(chunks,{type:'video/webm'}); let binary=''; for(const byte of new Uint8Array(await blob.arrayBuffer()))binary+=String.fromCharCode(byte);
  await window.electronAPI.__smokeSetMedia({supported:true,mimeType:'video/webm',bytes:blob.size,dataUrl:'data:video/webm;base64,'+btoa(binary),frameDataUrl,note:'本机Canvas/MediaRecorder样例，非模型效果；无真人素材或真实麦克风'});
  await idle(); const portrait=document.querySelector('input[data-reference-role=portrait]'), other=document.querySelector('input[data-reference-role=background]'); assert(portrait && other,'缺少独立双图区文件输入');
  const pngBlob=await(await fetch(frameDataUrl)).blob(); const files=names=>names.map(name=>new File([pngBlob],name,{type:'image/png'}));
  const upload=(input,values)=>{const transfer=new DataTransfer();values.forEach(value=>transfer.items.add(value));Object.defineProperty(input,'files',{configurable:true,value:transfer.files});input.dispatchEvent(new Event('change',{bubbles:true}));};
  upload(portrait,files(['portrait-a.png','portrait-b.png'])); await waitFor(()=>image('portrait-a.png') && image('portrait-b.png'),'人像多图缩略图'); await idle();
  upload(other,files(['background.png','product.png'])); await waitFor(()=>image('background.png') && image('product.png'),'其他多图缩略图'); await idle();
  const firstAssetCount=document.querySelectorAll('img').length; const remove=buttons().find(el=>el.getAttribute('aria-label')==='移除 portrait-a.png');assert(remove,'缺少删除按钮');remove.click();await sleep(100);await idle();await waitFor(()=>!image('portrait-a.png'),'删除缩略图');const afterRemoveCount=document.querySelectorAll('img').length;assert(afterRemoveCount===firstAssetCount-1,'删除未同步');
  upload(portrait,files(['portrait-a.png']));await waitFor(()=>image('portrait-a.png'),'重新添加人像');await idle();
  await click('同意肖像使用');await click('同意音色使用');const oldConfirm=window.confirm;window.confirm=()=>true;
  try {
    // 原生选择器在隔离进程返回合成素材；其后使用真实导入、裁剪、WAV与视频转换链路。
    const paidBefore=(await calls()).filter(call=>['voice.enroll','voice.preview','shot.audio','shot.frame','shot.submit'].includes(call.op)).length;
    await click('导入录音 / MP4 提音');await waitFor(()=>document.querySelector('[aria-label="提取声音结束时间"]'),'声音源区间');
    const voiceFlow=document.querySelector('[data-reference-flow="voice-import"]');
    assert(voiceFlow.textContent.includes('synthetic-reference.mp4'),'声音源导入未显示文件');
    setValue(document.querySelector('[aria-label="提取声音开始时间"]'),'1');setValue(document.querySelector('[aria-label="提取声音结束时间"]'),'6');await sleep(80);
    await click('提取为录样并回听');await waitFor(()=>document.querySelector('audio[aria-label="本人录样回听"]'),'提取后录样回听');
    await click('添加参考视频');await click('本机预览');
    const reference=document.querySelector('video[aria-label="参考视频1预览"]');assert(reference,'缺少独立参考视频预览');reference.muted=true;
    await waitFor(()=>reference.readyState>=2,'参考视频可解码');await reference.play();await waitFor(()=>reference.currentTime>0,'参考视频实际播放');reference.pause();
    assert((await calls()).filter(call=>['voice.enroll','voice.preview','shot.audio','shot.frame','shot.submit'].includes(call.op)).length===paidBefore,'本地导入或裁剪产生收费调用');
    const mediaImport={voiceSourceImported:true,range:{startMs:1000,endMs:6000},realWavExtracted:true,independentVideoImported:true,referenceVideoPlayed:reference.currentTime>0,noAutomaticPaidCalls:true};
    assert(findButton('跟读参考文案').getAttribute('aria-pressed')==='true' && document.querySelector('[data-recording-guide]'),'默认未显示跟读引导');
    const beforeMode=(await calls()).length;await click('自由录制');assert(!document.querySelector('[data-recording-guide]'),'自由录制仍强制显示文案');await click('跟读参考文案');assert((await calls()).length===beforeMode,'切换录样方式不应发起请求');
    assert(findButton('登记音色').disabled,'未回听就允许登记');
    const playAudio=async label=>{const audio=document.querySelector('audio[aria-label="'+label+'"]');assert(audio,'缺少音频: '+label);await waitFor(()=>audio.readyState>=2,'音频可解码: '+label);await audio.play();await waitFor(()=>audio.currentTime>0,'音频播放时钟: '+label,10000);audio.pause();assert(audio.currentTime>0 && !audio.error,'音频未实际播放: '+label);return{label,played:true,readyState:audio.readyState};};
    const recordingPlayback=await playAudio('本人录样回听');await waitFor(()=>!findButton('登记音色').disabled,'回听解锁登记');
    const replacementSeed=await window.electronAPI.referenceVideo({op:'assets.record',data:window.electronAPI.__smokeWavBase64,mimeType:'audio/wav',durationMs:1200,sampleRate:16000,channels:1});assert(replacementSeed.success,'替换隔离录样失败');await click('刷新');assert(findButton('登记音色').disabled,'新录样错误继承了旧回听标记');await playAudio('本人录样回听');await waitFor(()=>!findButton('登记音色').disabled,'新录样回听解锁登记');
    await click('登记音色');await waitFor(()=>document.body.innerText.includes('音色已登记'),'音色状态');
    const audition=document.querySelector('#voice-audition-text');assert(audition && audition.maxLength===200,'缺少独立试听文案或上限');const originalAudition=audition.value;assert(originalAudition && !document.querySelector('[data-recording-guide]').textContent.includes(originalAudition),'试听文案与录样文案相同');
    const beforeAudition=(await calls()).filter(call=>call.op==='voice.preview').length;window.confirm=()=>false;await click('生成音色试听');assert((await calls()).filter(call=>call.op==='voice.preview').length===beforeAudition,'取消试听仍发起收费请求');
    const customAudition='这是一段新的音色试听内容，不会替换视频台词。';setValue(audition,customAudition);await sleep(80);window.confirm=()=>true;await click('生成音色试听');await waitFor(()=>document.querySelector('audio[aria-label="复刻音色试听"]'),'换句试听音频');const auditionPlayback=await playAudio('复刻音色试听');
    const auditionCall=(await calls()).filter(call=>call.op==='voice.preview').at(-1);assert(auditionCall.text===customAudition && auditionCall.costConfirmed===true,'试听未使用当前编辑文案或费用确认');
    setValue(audition,'修改后不应沿用旧音频。');await sleep(80);assert(!document.querySelector('audio[aria-label="复刻音色试听"]'),'编辑文案后仍展示旧试听');setValue(audition,'   ');await sleep(80);assert(findButton('生成音色试听').disabled,'空白试听文案可提交');setValue(audition,customAudition);await sleep(80);
    const voiceGuide={defaultGuided:true,freeModeNoRequest:true,reviewRequired:true,newSampleReviewReset:true,recordingPlayback,auditionPlayback,cancelNoRequest:true,customAuditionUsed:true,stalePreviewHidden:true,emptyAuditionBlocked:true};
    await click('下一步：选择或粘贴脚本');await click('加载历史脚本');await waitFor(()=>document.querySelector('#history-script option[value=history-smoke]'),'历史脚本');
    setValue(document.querySelector('#history-script'),'history-smoke');await sleep(80);await waitFor(()=>document.querySelector('#history-snapshot option[value=snapshot-smoke]'),'快照选项');setValue(document.querySelector('#history-snapshot'),'snapshot-smoke');await sleep(80);await click('创建分镜项目');await waitFor(()=>document.querySelector('article[data-shot-id] textarea'),'历史分镜');
    const historyDialogue=document.querySelector('article[data-shot-id] textarea').value;assert(historyDialogue==='快照台词原文。','未使用指定快照');const historyProject={source:'history',scriptId:'history-smoke',snapshotId:'snapshot-smoke',dialogue:historyDialogue};
    await click('直接粘贴脚本');const content=['直接粘贴项目原文：第一镜保留这句。','第二镜也必须保留。'].join(String.fromCharCode(10));setValue(document.querySelector('#pasted-script'),content);await sleep(100);await click('创建分镜项目');await waitFor(()=>[...document.querySelectorAll('article[data-shot-id] textarea')].some(el=>el.value.includes('直接粘贴项目原文')),'粘贴原文分镜');
    const cards=[...document.querySelectorAll('article[data-shot-id]')];assert(cards.length===2,'粘贴两段应产生两镜');const textProject={source:'text',content,preserved:cards.map(card=>card.querySelector('textarea').value).join(String.fromCharCode(10))===content};assert(textProject.preserved,'台词被改写');
    const videoEvidence=[];let deniedSubmitCalls=-1;
    for(const [index,card] of cards.entries()) {
      await click('试镜语音',card);await waitFor(()=>card.querySelector('audio[src]'),'口播预览');await click('确认音频',card);assert(findButton('音频已确认',card) && findButton('确认画面',card).disabled,'确认音频错误联动画面');
      await click('试镜画面',card);await waitFor(()=>card.querySelector('img')?.naturalWidth>0,'确认图可解码');await click('确认画面',card);assert(findButton('画面已确认',card),'画面未确认');
      if(index===0) {const before=(await calls()).filter(call=>call.op==='shot.submit').length;window.confirm=message=>!message.includes('当前使用 HappyWan');await click('提交本镜',card);const after=(await calls()).filter(call=>call.op==='shot.submit').length;deniedSubmitCalls=after-before;assert(deniedSubmitCalls===0,'取消风险后仍提交');}
      window.confirm=()=>true;await click('提交本镜',card);await waitFor(()=>findButton('刷新状态',card),'任务已提交');await click('刷新状态',card);await waitFor(()=>card.querySelector('video[src]'),'视频地址回填');
      const video=card.querySelector('video');video.muted=true;await waitFor(()=>video.readyState>=2 && video.videoWidth>0,'测试视频解码');await video.play();await waitFor(()=>video.currentTime>0,'片段播放时钟',10000);video.pause();const playback={srcNonEmpty:Boolean(video.src),localDataUrl:video.src.startsWith('data:video/'),readyState:video.readyState,width:video.videoWidth,played:video.currentTime>0,error:video.error?.message||''};assert(playback.played && !playback.error,'视频未实际播放');videoEvidence.push(playback);
      const submitted=(await calls()).filter(call=>call.op==='shot.submit').at(-1);assert(submitted?.riskConfirmed===true && submitted.costConfirmed===true,'缺少明确的费用和风险确认');
      await click('保存片段',card);assert(document.body.innerText.includes('片段已保存'),'保存片段未回显');await click('采用此镜',card);
    }
    await click('查看任务与导出');const beforeLocal=(await calls()).filter(call=>['voice.enroll','voice.preview','shot.audio','shot.frame','shot.submit'].includes(call.op)).length;
    await click('预览成片');assert([...document.querySelectorAll('video')].some(el=>el.getAttribute('aria-label')==='完整成片预览' && el.src),'成片预览接口未连接');const composed=document.querySelector('video[aria-label="完整成片预览"]');composed.muted=true;await waitFor(()=>composed.readyState>=2 && composed.videoWidth>0,'真实成片可解码',15000);await composed.play();await waitFor(()=>composed.currentTime>0,'成片播放时钟',10000);composed.pause();const compositionPlayback={played:composed.currentTime>0,readyState:composed.readyState,width:composed.videoWidth,error:composed.error?.message||''};assert(compositionPlayback.played && !compositionPlayback.error,'真实成片未实际播放');await click('保存成片 MP4');assert(document.body.innerText.includes('成片已保存'),'成片保存未回显');const afterLocal=(await calls()).filter(call=>['voice.enroll','voice.preview','shot.audio','shot.frame','shot.submit'].includes(call.op)).length;assert(beforeLocal===afterLocal,'本地合成保存重复收费');
    return {mediaImport,voiceGuide,historyProject,textProject,firstAssetCount,afterRemoveCount,deniedSubmitCalls,videoEvidence,compositionPreviewContractOnly:false,compositionPlayable:true,compositionPlayback,microphoneHardwareTested:false,externalPaidModelCalls:0};
  } finally { window.confirm=oldConfirm; }
}

async function takeEvidence() {
  const layouts=[];
  for (const [tab,label] of [['jobs','任务与导出'],['setup','同意与素材'],['shots','台词与分镜']]) {
    for (const [size,width,height] of [['desktop',1440,1000],['mobile',390,844]]) {
      window.setContentSize(width,height);
      await window.webContents.executeJavaScript('([...document.querySelectorAll('+JSON.stringify('button')+')].find(el=>(el.textContent||'+JSON.stringify('')+').trim()==='+JSON.stringify(label)+'))?.click()');
      await new Promise(resolve=>setTimeout(resolve,200));
      const layout=await window.webContents.executeJavaScript('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})');
      assert.ok(layout.scrollWidth<=layout.width+2,'界面出现横向溢出: '+tab+' '+size);
      const suffix=tab==='jobs'?size:tab+'-'+size;
      const imagePath=path.join(evidenceRoot,'reference-user-flow-'+suffix+'.png');
      fs.writeFileSync(imagePath,(await window.webContents.capturePage()).toPNG());
      layouts.push({tab,size,...layout,imagePath});
    }
  }
  window.setContentSize(1440,1000);
  await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='同意与素材').click()");
  for (const flow of ['voice-import','video-reference']) {
    await window.webContents.executeJavaScript("document.querySelector('[data-reference-flow=\""+flow+"\"]').scrollIntoView({block:'center'})");
    await new Promise(resolve=>setTimeout(resolve,200));
    writeFile(path.join(evidenceRoot,'reference-'+flow+'.png'),(await window.webContents.capturePage()).toPNG());
  }
  return layouts;
}

async function checkReadinessNotices() {
  async function waitText(text) {
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      const body = await window.webContents.executeJavaScript("document.body.innerText");
      if (body.includes(text)) return body;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw new Error('未显示预期就绪诊断：' + text);
  }
  const offline = await waitText('本地运行器检查失败（模拟）');
  assert.ok(!offline.includes('模型或临时素材托管尚未配置完整'), '服务端故障不应误报本地模型配置');
  assert.ok(offline.includes('本地运行器异常'));
  writeFile(path.join(evidenceRoot, 'reference-readiness-offline.png'), (await window.webContents.capturePage()).toPNG());
  readinessScenario = 'media';
  await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '刷新').click()");
  const media = await waitText('本地素材输入能力尚未就绪');
  assert.ok(!media.includes('本地运行器检查失败（模拟）'), '刷新后须清除旧服务端错误');
  assert.ok(!media.includes('本人音色与口播尚未配置完整'));
  writeFile(path.join(evidenceRoot, 'reference-readiness-media.png'), (await window.webContents.capturePage()).toPNG());
  assert.ok(!cloudCalls.some(call => call.costConfirmed === true), '就绪诊断不能调用收费动作');
  readinessScenario = 'ready';
  await window.webContents.executeJavaScript("Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '刷新').click()");
  const recovered = await waitText('模型配置完整');
  assert.ok(!recovered.includes('本地素材输入能力尚未就绪'), '恢复后须清除缺项提示');
  return { offlineExplained: true, mediaHostExplained: true, recovered: true, paidCalls: 0 };
}

async function main() {
  fs.mkdirSync(evidenceRoot, { recursive: true });
  tooling = verifyReferenceMediaBundle(mediaToolsRoot);
  app.disableHardwareAcceleration(); app.setPath('userData', dataRoot); await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => { requests.push(details.url); callback({ cancel: true }); });
  globalThis.fetch = async () => { throw new Error('Network disabled by referenceUserFlowSmoke'); };
  await installBridge(); await buildHarness();
  window = new BrowserWindow({ show: false, width: 1440, height: 1000, webPreferences: { preload: createPreload(), contextIsolation: true, sandbox: false, backgroundThrottling: false } });
  window.webContents.setAudioMuted(true); await window.loadFile(path.join(distRoot, 'index.html'));
  const readiness = await checkReadinessNotices();
  const result = await window.webContents.executeJavaScript(pageCode(), true);
  result.readiness = readiness;
  result.exportPath = exportCalls.at(-1)?.outputPath || '';
  const layouts = await takeEvidence();
  const submitted=cloudCalls.filter(call=>call.op==='shot.submit');assert.ok(submitted.length>0);
  for(const call of submitted){assert.equal(call.referenceVideoDataUrls.length,1,'参考视频未传递');assert.ok(call.referenceVideoDataUrls[0].startsWith('data:video/mp4;base64,'));assert.ok(call.prompt.includes('人物口播台词：'));}
  result.mediaImport.submissionsCarryOnlyIndependentVideos=true;
  const evidence = { success: true, ...result, layouts, requests, externalRequests: requests.filter(url => /^https?:|^ws:/i.test(url)), ipcOps: ipcCalls.map(call => call.op), cloudOps: cloudCalls.map(call => ({ op: call.op, costConfirmed: call.costConfirmed, riskConfirmed: call.riskConfirmed })), exportCalls, media: mediaSample, videoTooling: { ...tooling, ffmpeg:true, ffprobe:true, playableMp4Sample:true, note:'真实 FFmpeg 合成并在视频元素播放；云端模型仍为模拟，无真人素材' } };
  writeFile(path.join(evidenceRoot, 'reference-user-flow-smoke.json'), JSON.stringify(evidence, null, 2));
  assert.equal(evidence.externalRequests.length, 0, '检测到外网请求');
  assert.ok(fs.existsSync(result.exportPath), '导出路径不存在');
  console.log(JSON.stringify({ success: true, evidence: path.join(evidenceRoot, 'reference-user-flow-smoke.json'), desktop: path.join(evidenceRoot, 'reference-user-flow-desktop.png'), mobile: path.join(evidenceRoot, 'reference-user-flow-mobile.png'), mp4Playable: true }));
  completed = true;
}

function cleanup() {
  const target = path.resolve(dataRoot);
  if (path.dirname(target) !== evidenceRoot || !path.basename(target).startsWith('data-')) return;
  try { fs.rmSync(target, { recursive: true, force: true }); } catch (error) { try { writeFile(path.join(evidenceRoot, 'cleanup-error.log'), `${error?.stack || error}\n`); } catch {} }
}

function fail(error) {
  const message = error?.stack || String(error);
  try { writeFile(path.join(evidenceRoot, 'reference-user-flow-failure.log'), message + '\n'); } catch {}
  try { writeFile(path.join(evidenceRoot, 'reference-user-flow-smoke.json'), JSON.stringify({ success: false, error: message, requests, ipcOps: ipcCalls.map(call => call.op), cloudOps: cloudCalls.map(call => call.op), media: mediaSample, videoTooling: { ffmpeg: Boolean(tooling), ffprobe: Boolean(tooling), playableMp4Sample: false } }, null, 2)); } catch {}
  console.error(message); clearTimeout(timer); window?.close(); cleanup(); app.exit(1);
}

app.on('will-quit', () => { if (!completed) process.exitCode = 1; cleanup(); });
timer = setTimeout(() => fail(new Error('reference user flow smoke timed out')), 240000);
main().then(() => { clearTimeout(timer); window?.close(); app.quit(); }).catch(fail);
