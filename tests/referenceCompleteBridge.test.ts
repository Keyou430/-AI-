import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII=';
const wav='UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
async function fixture(content='大家好。欢迎了解新产品。'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'complete-bridge-'));const calls:Record<string,unknown>[]=[];let renders=0,checksFail=false;
 const receipts=new Map<string,Record<string,unknown>>();
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[],getHistory:async()=>undefined,
 completeMedia:{preflight:async()=>{},measureAudio:async()=>2.5,prepareFrame:async(_source,output)=>{await fs.writeFile(output,Buffer.from(png,'base64'));}},
 chooseExport:async()=>path.join(root,'saved','完整视频.mp4'),
 exportVideo:async(shots,output,options)=>{renders++;assert.ok(shots.length);assert.equal(options?.aspectRatio,'9:16');assert.equal(options?.strictAudio,true);assert.ok(options?.subtitles?.length);await fs.writeFile(output,'complete-fixture');return {outputPath:output};},
 cloud:async(_owner,request)=>{calls.push(structuredClone(request));let response:Record<string,unknown>;switch(request.op){
 case 'capabilities':return {completeWorkflowVersion:1,routingVersion:1,providers:{cosyvoice:true,wan:true},frameGeneration:false,frameProtocol:'dashscope-image',frameMaxImages:3,videoProtocol:'dashscope-wan-s2v',profileIds:{video:'frozen-video'},mediaHost:true};
 case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};
 case 'consent.set':return {consent:{granted:request.granted===true}};
 case 'voice.enroll':return {voiceId:'voice'};case 'voice.status':return {voiceId:'voice',status:'ready'};
 case 'workflow.check':if(checksFail)throw Error('历史视频配置已丢失');return {ready:true};
 case 'request.status':return receipts.has(String(request.requestId))?{requestState:'done',response:{success:true,data:receipts.get(String(request.requestId))}}:{requestState:'pending'};
 case 'shot.audio':response={assetId:'audio-'+request.requestId};break;
 case 'frame.register':return {assetId:'single-master'};
 case 'shot.submit':assert.equal(request.profileId,'frozen-video');response={shotId:'video-'+request.requestId};break;
 case 'shot.poll':return {status:'succeeded',assetId:String(request.shotId)};
 case 'asset.get':return {content:String(request.assetId).startsWith('audio-')?'data:audio/wav;base64,'+wav:'data:video/mp4;base64,'+Buffer.from('video').toString('base64')};
 default:throw Error('Unexpected '+request.op);}
 receipts.set(String(request.requestId),response);return response;},};
 const run=async(request:ReferenceVideoRequest,owner='owner')=>createReferenceDesktopBridge(deps).run(owner,request);
 const ok=async(request:ReferenceVideoRequest)=>{const r=await run(request);assert.equal(r.success,true,r.error);return r.data as any;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 const imported=await ok({op:'assets.import',role:'portrait',files:[{name:'本人.png',type:'image/png',data:png,isPrimary:true}]});
 const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:wav});await ok({op:'voice.enroll',assetId:sample.asset.id,requestId:'voice-enroll',costConfirmed:true});await ok({op:'voice.status'});
 const p=(await ok({op:'project.create',source:'text',content})).project;
 const plan=async()=> (await ok({op:'project.plan',projectId:p.id,settings:{}})).plan;
 const start=async()=>{const quote=await plan();return (await ok({op:'project.start',projectId:p.id,planId:quote.id,maxPaidOperations:quote.maxPaidOperations,costConfirmed:true})).project;};
 const finish=async()=>{let project=(await ok({op:'project.status',projectId:p.id})).project;for(let i=0;i<50&&project.task?.status==='running';i++)project=(await ok({op:'project.advance',projectId:p.id})).project;return project;};
 return {root,deps,calls,p,plan,start,finish,ok,run,portraitId:imported.assets[0].id,setChecksFail:()=>{checksFail=true;},get renders(){return renders;},close:()=>fs.rm(root,{recursive:true,force:true})};
}
test('重建桌面桥逐步恢复整片，全流程只输出完整视频与SRT',async()=>{const f=await fixture();try{
 const state=await f.ok({op:'state'});assert.equal(state.configured,false);assert.equal(state.completeConfigured,true);
 const quote=await f.plan();assert.equal(JSON.stringify(quote).includes('portrait.png'),false);
 await f.start();assert.equal((await f.run({op:'project.preview',projectId:f.p.id})).success,false);
 const blocked=await f.run({op:'assets.remove',assetId:f.portraitId});assert.equal(blocked.success,false);
 const project=await f.finish();assert.equal(project.task.status,'succeeded');assert.equal(project.completeReady,true);assert.equal(f.renders,1);
 assert.equal(project.shots[0].audioConfirmed,false);assert.equal(project.shots[0].frameConfirmed,false);
 const calls=f.calls.length;const preview=await f.ok({op:'project.preview',projectId:f.p.id});assert.ok(preview.previewUrl.startsWith('data:video/mp4;base64,'));
 const saved=await f.ok({op:'project.export',projectId:f.p.id,format:'mp4',includeSubtitles:true});assert.equal(await fs.readFile(saved.download,'utf8'),'complete-fixture');assert.match(await fs.readFile(saved.subtitles,'utf8'),/00:00:02,500/);
 assert.equal(f.calls.length,calls);assert.equal(f.renders,1);assert.equal(f.calls.filter(c=>c.op==='frame.register').length,1);
 assert.equal((await f.run({op:'project.status',projectId:f.p.id},'other')).success,false);
}finally{await f.close();}});
test('必须匹配计划与费用上限，素材更改后旧确认无效',async()=>{const f=await fixture();try{
 const q=await f.plan();for(const override of [{costConfirmed:false},{maxPaidOperations:999},{planId:'other'}])assert.equal((await f.run({op:'project.start',projectId:f.p.id,planId:q.id,maxPaidOperations:q.maxPaidOperations,costConfirmed:true,...override})).success,false);
 await f.ok({op:'assets.remove',assetId:f.portraitId});assert.equal((await f.run({op:'project.start',projectId:f.p.id,planId:q.id,maxPaidOperations:q.maxPaidOperations,costConfirmed:true})).success,false);
 assert.equal(f.calls.some(c=>c.op==='shot.audio'),false);
}finally{await f.close();}});
test('配置缺失在首个收费检查点前停止，暂停可保持已完成步骤',async()=>{const f=await fixture();try{
 await f.start();f.setChecksFail();const project=await f.finish();assert.equal(project.task.status,'paused');assert.equal(project.task.paidOperations,0);assert.equal(f.calls.some(c=>c.op==='shot.audio'),false);
}finally{await f.close();}});
test('重复开始不创建第二个任务，暂停后推进不触发收费',async()=>{const f=await fixture();try{
 const first=await f.start();const second=await f.ok({op:'project.start',projectId:f.p.id,planId:'ignored'});assert.equal(second.project.task.id,first.task.id);
 await f.ok({op:'project.pause',projectId:f.p.id});await f.ok({op:'project.advance',projectId:f.p.id});assert.equal(f.calls.some(c=>c.op==='shot.audio'),false);
 await f.ok({op:'project.resume',projectId:f.p.id});assert.equal((await f.finish()).task.status,'succeeded');
}finally{await f.close();}});

test('整片预览大小与字幕导出继续受本账号文件边界保护',async(t)=>{const f=await fixture();try{await f.start();await f.finish();const stateFile=path.join(f.root,(await fs.readdir(f.root,{recursive:true})).find(file=>file.endsWith('reference-video.json'))!);const state=JSON.parse(await fs.readFile(stateFile,'utf8'));const task=state.projects[0].complete;const originalStat=fs.lstat.bind(fs);t.mock.method(fs,'lstat',async(...args:Parameters<typeof fs.lstat>)=>{const info=await originalStat(...args);return String(args[0])===task.outputPath?Object.assign(Object.create(info),{size:201*1024*1024}):info;});const calls=f.calls.length;const tooLarge=await f.run({op:'project.preview',projectId:f.p.id});assert.equal(tooLarge.success,false);assert.match(tooLarge.error||'',/200 MB/);t.mock.restoreAll();task.subtitlePath=path.join(f.root,'outside-owner.srt');await fs.writeFile(task.subtitlePath,'isolated-private-fixture');await fs.writeFile(stateFile,JSON.stringify(state));const outside=await f.run({op:'project.export',projectId:f.p.id,format:'mp4',includeSubtitles:true});assert.equal(outside.success,false);assert.equal(f.calls.length,calls);await assert.rejects(fs.access(path.join(f.root,'saved','完整视频.srt')));}finally{t.mock.restoreAll();await f.close();}});
test('成片本机文件丢失时给出明确提示而不重发收费请求',async()=>{const f=await fixture();try{await f.start();await f.finish();const stateFile=path.join(f.root,(await fs.readdir(f.root,{recursive:true})).find(file=>file.endsWith('reference-video.json'))!);const state=JSON.parse(await fs.readFile(stateFile,'utf8'));await fs.unlink(state.projects[0].complete.outputPath);const calls=f.calls.length;const missing=await f.run({op:'project.preview',projectId:f.p.id});assert.equal(missing.success,false);assert.match(missing.error||'',/本机文件已丢失/);assert.equal((missing.error||'').includes(f.root),false);assert.equal(f.calls.length,calls);assert.equal(f.renders,1);}finally{await f.close();}});

test('第六段400跨桥重启后可单独补做，账号隔离且导出唯一带字幕成片',async()=>{const f=await fixture('第一句。第二句。第三句。第四句。第五句。第六句。');try{
 const original=f.deps.cloud!;let failedRequest='';let submitted=0;const failure={disposition:'rejected',httpStatus:400,providerCode:'InvalidParameter',providerRequestId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',parameter:'duration'};
 f.deps.cloud=async(owner,request)=>{if(request.op==='shot.submit'){submitted++;if(String(request.requestId).endsWith(':video-6')){failedRequest=String(request.requestId);return {success:false,error:{code:'PROVIDER_REJECTED',message:'供应商失败',providerFailure:failure}};}}if(request.op==='request.status'&&request.requestId===failedRequest)return {requestState:'done',response:{success:false,error:{code:'PROVIDER_REJECTED',providerFailure:failure}}};return original(owner,request);};
 await f.start();let p=await f.finish();assert.equal(p.task.status,'paused');assert.equal(p.task.completedSegments,5);assert.equal(p.task.errorCode,'PROVIDER_REJECTED');assert.equal(p.task.providerFailure.providerCode,'InvalidParameter');assert.equal(submitted,6);assert.equal(f.renders,0);
 const request={op:'project.recover' as const,projectId:p.id,taskId:p.task.id,sourceRequestId:p.task.recovery.sourceRequestId,action:'retry',noResultConfirmed:true,costConfirmed:true,maxPaidOperations:p.task.recovery.nextMaxPaidOperations};
 assert.equal((await f.run(request,'other')).success,false);await f.ok(request);assert.equal((await f.run(request)).success,false);p=await f.finish();assert.equal(p.task.status,'succeeded');assert.equal(p.task.paidOperations,13);assert.equal(p.task.maxPaidOperations,13);assert.equal(submitted,7);assert.equal(f.calls.filter(c=>c.op==='shot.audio').length,6);assert.equal(f.calls.filter(c=>c.op==='frame.register').length,1);assert.equal(f.renders,1);
 const saved=await f.ok({op:'project.export',projectId:p.id,format:'mp4',includeSubtitles:true});assert.equal(await fs.readFile(saved.download,'utf8'),'complete-fixture');assert.match(await fs.readFile(saved.subtitles,'utf8'),/00:00:15,000/);
}finally{await f.close();}});
test('单段恢复仍检查原输入和原模型配置，校验失败不扩张预算',async()=>{const f=await fixture();try{const original=f.deps.cloud!;f.deps.cloud=async(owner,request)=>{if(request.op==='shot.submit')throw Error('网络中断');return original(owner,request);};await f.start();const p=await f.finish();assert.equal(p.task.status,'paused');f.setChecksFail();const result=await f.run({op:'project.recover',projectId:p.id,taskId:p.task.id,sourceRequestId:p.task.recovery.sourceRequestId,action:'retry',noResultConfirmed:true,costConfirmed:true,maxPaidOperations:p.task.maxPaidOperations+1});assert.equal(result.success,false);const current=(await f.ok({op:'project.status',projectId:p.id})).project;assert.equal(current.task.maxPaidOperations,p.task.maxPaidOperations);assert.equal(current.task.status,'paused');}finally{await f.close();}});
