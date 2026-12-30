import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
async function fixture(t:TestContext,options:{active?:string|null;running?:boolean;pending?:boolean;legacy?:boolean}={}) {
 const parent=path.resolve('.build-cache/native-subtitles-3.1.2/selection-tests');await fs.mkdir(parent,{recursive:true});const root=await fs.mkdtemp(path.join(parent,'case-'));t.after(async()=>{assert.equal(path.dirname(root),parent);await fs.rm(root,{recursive:true,force:true});});
 const owner='selection-owner';const dir=path.join(root,createHash('sha256').update(owner).digest('hex').slice(0,32));await fs.mkdir(dir);const raw=path.join(dir,'original.mp4');await fs.writeFile(raw,'unchanged-original');
 const task={id:'task-one',status:options.running?'running':'paused',stage:'video',settings:{aspectRatio:'9:16',resolution:'720P',subtitles:true},paidOperations:1,maxPaidOperations:1,resumable:true,plan:{mode:'single-pass'},segments:[{id:'1',text:'台词',videoPath:raw,cloudShotId:'vendor-task'}],requests:{'video-1':{requestId:'original-request',op:'shot.submit',...(options.pending?{}:{response:{shotId:'vendor-task'}})}},rawVideoPath:raw};
 const projects=[{id:'one',ownerId:owner,title:'旧成片',scriptId:'',source:'text',shots:[],consent:{likeness:true,voice:true},complete:task},{id:'two',ownerId:owner,title:'另一项目',scriptId:'',source:'text',shots:[],consent:{likeness:true,voice:true}}];
 const store={consent:{likeness:true,voice:true},assets:[],projects,paidRequests:{},...(options.legacy?{}:{activeProjectId:options.active===undefined?'two':options.active})};const file=path.join(dir,'reference-video.json');await fs.writeFile(file,JSON.stringify(store));let cloudCalls=0;
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[],getHistory:async()=>undefined,exportVideo:async()=>{throw Error('no composition');},cloud:async()=>{cloudCalls++;throw Error('offline configuration');}};
 const run=(request:Record<string,unknown>,account=owner)=>createReferenceDesktopBridge(deps).run(account,request as unknown as ReferenceVideoRequest);const ok=async(request:Record<string,unknown>)=>{const result=await run(request);assert.equal(result.success,true,result.error);return result.data as any;};
 return {root,file,raw,owner,run,ok,read:async()=>JSON.parse(await fs.readFile(file,'utf8')),get cloudCalls(){return cloudCalls;}};
}
test('新建仅清空当前选择，重建桥接后仍为空且不丢历史和计费',async t=>{
 const f=await fixture(t);const before=await f.read();const fresh=await f.ok({op:'project.new',acknowledgeActiveTasks:true});assert.equal(fresh.project,null);
 const data=await f.ok({op:'project.list'});assert.equal(data.activeProjectId,null);assert.equal(data.projects.length,2);const after=await f.read();assert.deepEqual(after.projects,before.projects);assert.deepEqual(after.paidRequests,before.paidRequests);assert.equal(after.activeProjectId,null);assert.equal(await fs.readFile(f.raw,'utf8'),'unchanged-original');assert.equal(f.cloudCalls,0);
 const state=await f.ok({op:'state',mode:'single-pass'});assert.equal(state.project,null);assert.equal((await f.run({op:'project.status'})).success,false);
});
test('历史选择持久化、只返回当前owner且不调用供应商',async t=>{
 const f=await fixture(t);const selected=await f.ok({op:'project.select',projectId:'one'});assert.equal(selected.project.id,'one');const list=await f.ok({op:'project.list'});assert.equal(list.activeProjectId,'one');assert.deepEqual(list.projects.map((p:any)=>p.id),['two','one']);assert.ok(list.projects.every((p:any)=>!('shots' in p)&&!('ownerId' in p)));assert.equal((await f.ok({op:'project.status'})).project.id,'one');assert.equal((await f.run({op:'project.select',projectId:'one'},'other-owner')).success,false);assert.equal(f.cloudCalls,0);
});
test('旧存储仅迁移一次；显式null不能被当作缺失而恢复最后项目',async t=>{
 const f=await fixture(t,{legacy:true});assert.equal((await f.ok({op:'project.list'})).activeProjectId,'two');assert.equal((await f.read()).activeProjectId,'two');await f.ok({op:'project.new',acknowledgeActiveTasks:true});assert.equal((await f.ok({op:'project.list'})).activeProjectId,null);assert.equal(f.cloudCalls,0);
});
test('运行中或未知收费结果必须确认，但新建不取消任务、不扩大授权',async t=>{
 const f=await fixture(t,{running:true,pending:true});const before=await f.read();const denied=await f.run({op:'project.new'});assert.equal(denied.success,false);assert.equal(denied.errorCode,'ACTIVE_TASK_ACKNOWLEDGEMENT_REQUIRED');const list=await f.ok({op:'project.list'});assert.equal(list.hasRunningTask,true);assert.equal(list.hasUnconfirmedRequest,true);await f.ok({op:'project.new',acknowledgeActiveTasks:true});assert.deepEqual((await f.read()).projects,before.projects);assert.equal(f.cloudCalls,0);
});
test('创建新项目会设置当前选择，不能因为旧项目是最后一个而串用',async t=>{
 const f=await fixture(t,{active:null});const p=(await f.ok({op:'project.create',source:'text',content:'这是新任务台词。',title:'新内容'})).project;assert.equal((await f.ok({op:'project.list'})).activeProjectId,p.id);assert.equal((await f.ok({op:'project.status'})).project.id,p.id);assert.equal((await f.read()).projects.length,3);assert.equal(f.cloudCalls,0);
});

test('已启动的整片即使已暂停或已有结果，也不能重新规划覆盖原任务',async t=>{
 const f=await fixture(t);const before=await f.read();const result=await f.run({op:'project.plan',projectId:'one',mode:'single-pass'});assert.equal(result.success,false);assert.equal(result.errorCode,'PROJECT_ALREADY_STARTED');assert.deepEqual((await f.read()).projects,before.projects);assert.equal(f.cloudCalls,0);
});
test('历史遗留的另一份计划不能覆盖已存在的整片结果',async t=>{
 const f=await fixture(t);const seed=await f.read();seed.projects[0].planned={id:'different-plan',mode:'single-pass',maxPaidOperations:1,bindings:{videoProtocol:'dashscope-happywan'}};await fs.writeFile(f.file,JSON.stringify(seed));const result=await f.run({op:'project.start',projectId:'one',planId:'different-plan',costConfirmed:true,riskConfirmed:true,maxPaidOperations:1});assert.equal(result.success,false);assert.equal(result.errorCode,'PROJECT_ALREADY_STARTED');assert.deepEqual((await f.read()).projects,seed.projects);assert.equal(f.cloudCalls,0);
});
