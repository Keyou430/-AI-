import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII=';
const wav='UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'single-video-bridge-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});
 const logs:Array<{event:string;details:any}>=[];const calls:Record<string,unknown>[]=[];let offline=false,canceled=false;let selected:string|undefined=path.join(root,'saved','single.mp4');
 const deps:ReferenceDesktopBridgeDeps={root,logger:{write(_level,event,details){logs.push({event,details});}},listHistory:async()=>[],getHistory:async()=>undefined,completeMedia:{preflight:async()=>{},measureAudio:async()=>12,prepareFrame:async()=>{throw Error('no master frame');}},
  exportVideo:async()=>{throw Error('must never compose');},chooseExport:async()=>canceled?undefined:selected,chooseExportDirectory:async()=>canceled?undefined:path.join(root,'saved'),
  cloud:async(_owner,r)=>{calls.push({...r});if(offline)throw Error('configuration missing');switch(r.op){
  case 'capabilities':return {singleVideoWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true},mediaHost:true,profileIds:{video:'frozen-video'}};
  case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};case 'consent.set':return {consent:{granted:r.granted===true}};case 'workflow.check':return {ready:true};
  case 'frame.register':return {assetId:'frame'};case 'asset.register':return {assetId:'audio'};case 'shot.submit':return {shotId:'single-provider-task'};case 'shot.poll':return {status:'succeeded',assetId:'remote-video'};
  case 'asset.get':return {content:'data:video/mp4;base64,'+Buffer.from('native-video-audio').toString('base64')};default:throw Error('unexpected '+r.op);}}};
 const run=(r:ReferenceVideoRequest,owner='owner')=>createReferenceDesktopBridge(deps).run(owner,r);const ok=async(r:ReferenceVideoRequest)=>{const result=await run(r);assert.equal(result.success,true,result.error);return result.data as any;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 await ok({op:'assets.import',role:'portrait',files:[{name:'person.png',type:'image/png',data:png}]});
 const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:wav});
 const p=(await ok({op:'project.create',source:'text',content:['第一句。','第二句。'].join(String.fromCharCode(10))})).project;
 const plan=(await ok({op:'project.plan',projectId:p.id,mode:'single-pass',referenceAudioId:sample.asset.id,settings:{durationSec:45}})).plan;
 await ok({op:'project.start',projectId:p.id,planId:plan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});
 const file=path.join(root,(await fs.readdir(root,{withFileTypes:true})).find(e=>e.isDirectory()&&e.name!=='saved')!.name,'reference-video.json');
 const read=async()=>JSON.parse(await fs.readFile(file,'utf8'));const edit=async(action:(data:any)=>void)=>{const data=await read();action(data);await fs.writeFile(file,JSON.stringify(data));};
 const untilDownloaded=async()=>{for(let i=0;i<12;i++){const project=(await ok({op:'project.advance',projectId:p.id})).project;if(project.task.rawVideoReady)return project;}throw Error('no raw video');};
 return {root,p,plan,sample,calls,logs,ok,run,read,edit,untilDownloaded,setOffline:()=>{offline=true;},cancel:()=>{canceled=true;},select:(file:string)=>{selected=file;}};
}
test('无TTS绑定也能一次提交整片；下载后、后处理之前即可独立保存',async t=>{const f=await fixture(t);assert.equal(f.plan.mode,'single-pass');assert.equal(f.plan.maxPaidOperations,1);assert.equal(f.plan.storyboardCount,2);const p=await f.untilDownloaded();assert.equal(p.task.stage,'subtitles');assert.equal(p.completeReady,false);assert.equal(p.generatedVideoCount,1);f.setOffline();const before=await f.read(),count=f.calls.length;const result=await f.ok({op:'project.export',projectId:f.p.id,format:'mp4',generated:true});assert.equal(await fs.readFile(result.download,'utf8'),'native-video-audio');assert.deepEqual(await f.read(),before);assert.equal(f.calls.length,count);const preview=await f.ok({op:'project.preview',projectId:f.p.id,generated:true});assert.ok(preview.previewUrl.startsWith('data:video/mp4'));assert.equal((await f.run({op:'project.export',projectId:f.p.id,format:'mp4',generated:true},'other-owner')).success,false);assert.equal(f.calls.filter(c=>c.op==='shot.submit').length,1);assert.equal(f.calls.some(c=>['voice.enroll','shot.audio','shot.frame'].includes(String(c.op))),false);});
test('暂停或失败不锁保存；取消不改任务；不能覆盖任何输入资产',async t=>{const f=await fixture(t);await f.untilDownloaded();await f.edit(data=>{data.projects[0].complete.status='failed';data.projects[0].complete.message='subtitle failed';});f.setOffline();const before=await f.read();await f.ok({op:'project.export',projectId:f.p.id,format:'mp4',generated:true});f.cancel();assert.equal((await f.ok({op:'project.export',projectId:f.p.id,format:'mp4',generated:true})).canceled,true);assert.deepEqual(await f.read(),before);});
test('源文件保护与历史多个片段分别保存，不调用任何拼接',async t=>{const f=await fixture(t);await f.untilDownloaded();let source='';await f.edit(data=>{source=data.projects[0].complete.rawVideoPath;});f.select(source);const denied=await f.run({op:'project.export',projectId:f.p.id,format:'mp4',generated:true});assert.equal(denied.success,false);assert.match(denied.error!,/不能覆盖/);const second=path.join(path.dirname(source),'second.mp4');await fs.writeFile(second,'second-native');await f.edit(data=>{const work=data.projects[0].complete;delete work.plan.mode;delete work.mode;work.status='paused';work.segments.push({id:'2',text:'old',videoPath:second});});f.setOffline();const before=await f.read(),count=f.calls.length;const result=await f.ok({op:'project.export',projectId:f.p.id,format:'mp4',generated:true});assert.equal(result.downloads.length,2);assert.equal(await fs.readFile(result.downloads[1],'utf8'),'second-native');assert.deepEqual(await f.read(),before);assert.equal(f.calls.length,count);});

test('已下载原视频丢失仅报本地缺失，不发起下载或付费重做',async t=>{const f=await fixture(t);await f.untilDownloaded();const before=await f.read();const raw=before.projects[0].complete.rawVideoPath;await fs.unlink(raw);f.setOffline();const count=f.calls.length;const result=await f.run({op:'project.export',projectId:f.p.id,format:'mp4',generated:true});assert.equal(result.success,false);assert.match(result.error!,/文件已丢失/);assert.deepEqual(await f.read(),before);assert.equal(f.calls.length,count);});


test('本地音色改名和选择不改已提交任务快照，也不重新调用生成', async t => {
  const f = await fixture(t), before = await f.read(), count = f.calls.length;
  await f.ok({ op: 'assets.rename', assetId: f.sample.asset.id, name: '新的显示名称' });
  await f.ok({ op: 'voice.select', assetId: f.sample.asset.id });
  const after = await f.read();
  assert.deepEqual(after.projects, before.projects); assert.equal(f.calls.length, count);
  assert.equal(after.assets.find((a: any) => a.id === f.sample.asset.id).name, '新的显示名称');
  assert.equal(after.referenceAudioId, f.sample.asset.id);
});


test('任务失败结果记入日志，状态查询不产生新的模型调用', async t => {
  const f = await fixture(t);
  await f.edit(data => { data.projects[0].complete.status = 'failed'; });
  const count = f.calls.length;
  const result = await f.ok({ op: 'project.status', projectId: f.p.id });
  assert.equal(result.project.task.status, 'failed'); assert.equal(f.calls.length, count);
  const log = f.logs.filter(item => item.event === 'reference.operation.completed').at(-1);
  assert.equal(log?.details.kind, 'project.status'); assert.equal(log?.details.outcome, 'failed');
});
