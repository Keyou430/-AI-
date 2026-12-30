// 使用隔离导入文件，不删除用户原件，不调用供应商。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createReferenceDesktopBridge, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';
import { ReferenceVoiceImport } from '../src/components/reference/ReferenceVoiceImport';
import { ReferenceAssetsPanel } from '../src/components/reference/ReferenceAssetsPanel';
const owner = 'asset-removal-owner';
const originalBytes = Buffer.from('fixture-external-file-must-remain');
const wave = Buffer.from('RIFF-fixture-wave');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-remove-reupload-'));
  t.after(async () => {assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, {recursive:true,force:true});});
  const bridgeRoot = path.join(directory, 'managed');
  const ownerDir = path.join(bridgeRoot,createHash('sha256').update(owner).digest('hex').slice(0,32));
  await fs.mkdir(ownerDir,{recursive:true});
  const storeFile = path.join(ownerDir,'reference-video.json');
  const initial = {consent:{likeness:true,voice:true},assets:[],projects:[],paidRequests:{historical:{status:'pending'}},voiceId:'cloud-voice-unchanged',voiceStatus:'ready'};
  await fs.writeFile(storeFile,JSON.stringify(initial),'utf8');
  const external = path.join(directory,'external-original.mp4'); await fs.writeFile(external,originalBytes);
  const state = {selected:[external],cloudCalls:0};
  const deps = {root:bridgeRoot,listHistory:async ()=>[],getHistory:async ()=>undefined,exportVideo:async ()=>'',cloud:async ()=>{state.cloudCalls++;throw Error('unexpected provider call');},media:{choose:async ()=>state.selected,prepare:async(source:string,target:string,kind:string)=>{const bytes=await fs.readFile(source);await fs.writeFile(target,bytes);return {type:'video/mp4',size:bytes.length,durationMs:8000,hasAudio:true};},extractVoice:async(_source:string,target:string,start:number,end:number)=>{await fs.writeFile(target,wave);return {type:'audio/wav',size:wave.length,durationMs:end-start,hasAudio:true};}}};
  let bridge = createReferenceDesktopBridge(deps);
  const invoke = async(request:ReferenceVideoRequest):Promise<any>=>{const r=await bridge.run(owner,request);assert.equal(r.success,true,r.error);return r.data;};
  return {directory,ownerDir,storeFile,external,state,invoke,response:(request:ReferenceVideoRequest,actor=owner)=>bridge.run(actor,request),read:async()=>JSON.parse(await fs.readFile(storeFile,'utf8')),restart:()=>{bridge=createReferenceDesktopBridge(deps);}};
}
for (const kind of ['voiceSource','referenceVideo'] as const) test('外部文件可移除再导入同一文件且原件不变：'+kind,async t=>{
  const f=await fixture(t);const first=(await f.invoke({op:'assets.media.import',kind})).imported[0];const saved=await f.read();const managed=path.join(f.ownerDir,saved.assets[0].relativePath);
  assert.deepEqual(await fs.readFile(managed),originalBytes);await f.invoke({op:'assets.remove',assetId:first.id});await assert.rejects(fs.stat(managed),{code:'ENOENT'});
  assert.deepEqual(await fs.readFile(f.external),originalBytes);f.restart();const second=(await f.invoke({op:'assets.media.import',kind})).imported[0];assert.equal(second.name,first.name);assert.notEqual(second.id,first.id);
  const after=await f.read();assert.equal(after.assets.length,1);assert.equal(after.voiceId,'cloud-voice-unchanged');assert.deepEqual(after.paidRequests,{historical:{status:'pending'}});assert.equal(f.state.cloudCalls,0);
});

for(const role of ['portrait','background'] as const)test('图片移除后同名同内容可以重新上传：'+role,async t=>{
 const f=await fixture(t);const request={op:'assets.import' as const,role,files:[{name:'same.png',type:'image/png',size:png.length,data:png.toString('base64'),role}]};
 const first=(await f.invoke(request)).assets[0];await f.invoke({op:'assets.remove',assetId:first.id});const second=(await f.invoke(request)).assets[0];assert.notEqual(second.id,first.id);assert.equal(second.name,first.name);assert.equal(f.state.cloudCalls,0);
});

test('提取录样可单独移除，保留导入源与已登记音色，不重复收费',async t=>{
 const f=await fixture(t);const source=(await f.invoke({op:'assets.media.import',kind:'voiceSource'})).imported[0];const extracted=(await f.invoke({op:'assets.voice.extract',assetId:source.id,startMs:0,endMs:6000})).asset;
 const removed=await f.invoke({op:'assets.remove',assetId:extracted.id});assert.equal(removed.assets.some((a:any)=>a.id===extracted.id),false);assert.equal(removed.assets.some((a:any)=>a.id===source.id),true);
 const saved=await f.read();assert.equal(saved.voiceId,'cloud-voice-unchanged');assert.equal(saved.voiceStatus,'ready');assert.equal(f.state.cloudCalls,0);
 const again=(await f.invoke({op:'assets.voice.extract',assetId:source.id,startMs:0,endMs:6000})).asset;assert.notEqual(again.id,extracted.id);
});

test('缺失或失效的录样仍能移除，重录后可重新选择',async t=>{
 const f=await fixture(t);const recorded=(await f.invoke({op:'assets.record',mimeType:'audio/wav',data:wave.toString('base64')})).asset;const s=await f.read();s.assets[0].status='failed';await fs.rm(path.join(f.ownerDir,s.assets[0].relativePath));await fs.writeFile(f.storeFile,JSON.stringify(s),'utf8');f.restart();
 await f.invoke({op:'assets.remove',assetId:recorded.id});assert.equal((await f.read()).assets.length,0);assert.ok((await f.invoke({op:'assets.record',mimeType:'audio/wav',data:wave.toString('base64')})).asset.id);
});

test('进行中的任务保护素材，跨账号不能移除别人的文件',async t=>{
 const f=await fixture(t);const first=(await f.invoke({op:'assets.media.import',kind:'referenceVideo'})).imported[0];assert.equal((await f.response({op:'assets.remove',assetId:first.id},'other-owner')).success,false);
 const s=await f.read();s.projects=[{id:'project',shots:[{id:'shot',status:'processing'}]}];await fs.writeFile(f.storeFile,JSON.stringify(s),'utf8');f.restart();assert.equal((await f.response({op:'assets.remove',assetId:first.id})).success,false);assert.equal((await f.read()).assets.length,1);assert.deepEqual(await fs.readFile(f.external),originalBytes);
});

test('只能删除托管目录内文件，拒绝越界路径',async t=>{
 const f=await fixture(t);const first=(await f.invoke({op:'assets.media.import',kind:'voiceSource'})).imported[0];const s=await f.read();s.assets[0].relativePath=f.external;await fs.writeFile(f.storeFile,JSON.stringify(s),'utf8');f.restart();assert.equal((await f.response({op:'assets.remove',assetId:first.id})).success,false);assert.deepEqual(await fs.readFile(f.external),originalBytes);
});

test('多个历史声音源都能被选择并移除，不只展示最后上传的一项',()=>{
 const sources=[{id:'source1',name:'older-source.wav',type:'audio/wav',role:'voiceSource',durationMs:8000,status:'local'},{id:'source2',name:'latest-source.wav',type:'audio/wav',role:'voiceSource',durationMs:8000,status:'local'}];
 const html=renderToStaticMarkup(React.createElement(ReferenceVoiceImport,{source:sources[1],sources,disabled:false,onImport(){},onRemove(){},onExtract(){}} as any));assert.ok(html.includes('older-source.wav'));assert.ok(html.includes('latest-source.wav'));assert.ok(html.includes('已导入声音文件'));assert.ok(html.includes('移除源文件'));
});

test('失效视频、声音源和所有录样都有移除入口，不误开放失效素材预览和提取',()=>{
 const assets=[{id:'failed-source',name:'failed-source.mp4',type:'video/mp4',role:'voiceSource',status:'failed',durationMs:8000},{id:'failed-video',name:'failed-video.mp4',type:'video/mp4',role:'referenceVideo',status:'failed',durationMs:8000},{id:'old-recording',name:'old-recording.wav',type:'audio/wav',role:'recording',status:'local'},{id:'failed-recording',name:'failed-recording.wav',type:'audio/wav',role:'recording',status:'failed'}];
 const props={assets,consent:{likeness:true,voice:true},busy:false,inFlight:false,configured:true,sceneGroup:'',setSceneGroup(){},recording:false,recordingMs:0,enrolled:true,referenceVideoSupported:true,onImportMedia(){},onExtractVoice(){},onPreviewMedia(){},onConsent(){},onFiles(){},onRemove(){},onRecord(){},onEnroll(){},onNext(){},onVoicePreview(){}};
 const html=renderToStaticMarkup(React.createElement(ReferenceAssetsPanel,props as any));for(const name of ['failed-source.mp4','failed-video.mp4','old-recording.wav','failed-recording.wav'])assert.ok(html.includes(name),name);assert.ok(html.includes('移除录样'));assert.ok(html.includes('移除参考视频'));assert.ok(html.includes('移除源文件'));assert.equal(html.includes('本机预览'),false);
});
