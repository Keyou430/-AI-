import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';

async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'dialogue-editor-'));
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});
 const calls:Record<string,unknown>[]=[];
 const history={id:'history',title:'知识库二创稿',parsedStructure:{shots:[{shotNumber:1,audioContent:'口播：原有知识库卖点。'},{shotNumber:2,audioContent:'第二句原始台词。'}]}};
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[history],getHistory:async()=>history,exportVideo:async()=>{throw Error('must not compose');},completeMedia:{preflight:async()=>{},measureAudio:async()=>12,prepareFrame:async()=>{throw Error('must not generate');}},cloud:async(_owner,r)=>{calls.push({...r});switch(r.op){
 case 'capabilities':return {singleVideoWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true},mediaHost:true,profileIds:{video:'frozen-video'}};
 case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};
 case 'consent.set':return {consent:{granted:r.granted===true}};
 case 'workflow.check':return {ready:true};
 default:throw Error('Unexpected '+r.op);}}};
 const run=(request:ReferenceVideoRequest,owner='owner')=>createReferenceDesktopBridge(deps).run(owner,request);
 const ok=async(request:ReferenceVideoRequest)=>{const result=await run(request);assert.equal(result.success,true,result.error);return result.data as any;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 await ok({op:'assets.import',role:'portrait',files:[{name:'person.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII='}]});
 const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA='});
 const project=(await ok({op:'project.create',source:'history',scriptId:'history'})).project;
 const directory=(await fs.readdir(root,{withFileTypes:true})).find(entry=>entry.isDirectory())!.name;const storeFile=path.join(root,directory,'reference-video.json');
 const read=async()=>JSON.parse(await fs.readFile(storeFile,'utf8'));
 const edit=async(action:(store:any)=>void)=>{const store=await read();action(store);await fs.writeFile(storeFile,JSON.stringify(store));};
 const plan=async()=> (await ok({op:'project.plan',projectId:project.id,mode:'single-pass',referenceAudioId:sample.asset.id,settings:{durationSec:20}})).plan;
 return {root,run,ok,project,sample,calls,read,edit,plan};
}

test('完整台词可本地修改并持久化，不改工作台原稿、参考素材或发起模型调用',async t=>{
 const f=await fixture(t),before=await f.read(),count=f.calls.length;const edited=['改成更自然的开场。','知识库卖点：额定载重8吨。','新增收尾。'].join(String.fromCharCode(10));
 const result=await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:edited});
 assert.equal(result.project.dialogueText,edited);assert.equal(result.project.id,f.project.id);assert.equal(result.project.scriptId,'history');
 const after=await f.read();assert.deepEqual(after.projects[0].shots,before.projects[0].shots);assert.deepEqual(after.assets,before.assets);assert.equal(f.calls.length,count);
 assert.equal((await f.ok({op:'project.status',projectId:f.project.id})).project.dialogueText,edited);
});

test('保存完整台词使旧计划失效，新计划只使用修改后的文字',async t=>{
 const f=await fixture(t);const oldPlan=await f.plan();const edited='只朗读这份修改后的完整台词。';
 await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:edited});
 assert.equal((await f.ok({op:'project.status',projectId:f.project.id})).project.plan,undefined);
 const stale=await f.run({op:'project.start',projectId:f.project.id,planId:oldPlan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});assert.equal(stale.success,false);
 const plan=await f.plan();assert.ok(plan.promptPreview.includes(edited));assert.equal(plan.promptPreview.includes('原有知识库卖点'),false);assert.equal(plan.segmentCount,1);assert.equal(plan.maxPaidOperations,1);
 assert.equal(f.calls.some(c=>['shot.submit','shot.audio','shot.frame'].includes(String(c.op))),false);
});

test('空白、超长、非法类型和跨账号编辑均拒绝且不产生部分保存',async t=>{
 const f=await fixture(t);await f.plan();const before=await f.read();
 for(const dialogueText of ['', '  ', '字'.repeat(10001),null,42]){const result=await f.run({op:'project.dialogue.update',projectId:f.project.id,dialogueText});assert.equal(result.success,false);assert.deepEqual(await f.read(),before);}
 assert.equal((await f.run({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'篡改'},'other')).success,false);assert.deepEqual(await f.read(),before);
});

test('已提交任务的完整台词不可改，历史任务与原请求保持不变',async t=>{
 const f=await fixture(t);const plan=await f.plan();await f.ok({op:'project.start',projectId:f.project.id,planId:plan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});
 for(const status of ['running','paused','failed','succeeded']){await f.edit(store=>{store.projects[0].complete.status=status;});const before=await f.read();const result=await f.run({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'不应覆盖旧任务'});assert.equal(result.success,false);assert.deepEqual(await f.read(),before);}
 assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});

test('新完整台词编辑器直接可见，未保存修改在生成前自动保存',async()=>{
 const source=await fs.readFile(path.resolve('src/views/ReferenceVideoView.tsx'),'utf8');
 assert.ok(source.includes("aria-label='数字人完整台词'"));assert.match(source,/value=\{project && dialogueProjectId===project\.id \? dialogueDraft : pastedText\}/);assert.ok(source.includes('project.dialogue.update'));
 assert.ok(source.includes('dialogueDirty'));const generation=source.slice(source.indexOf('function generateComplete()'));assert.ok(generation.indexOf('project.dialogue.update')<generation.indexOf('project.plan'));assert.ok(generation.includes('const saved = await callReferenceVideo'));
 assert.equal(source.includes('台词（{project.shots.length}段'),false);
});

test('编辑台词后不能退回分段规划，正文变化后旧授权不能启动',async t=>{
 const f=await fixture(t);await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'编辑后的一份完整台词。'});
 const legacy=await f.run({op:'project.plan',projectId:f.project.id,settings:{durationSec:20}});assert.equal(legacy.success,false);
 const plan=await f.plan();await f.edit(store=>{store.projects[0].dialogueText='规划后再次变化的正文。';});
 const changed=await f.run({op:'project.start',projectId:f.project.id,planId:plan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});assert.equal(changed.success,false);assert.equal((await f.read()).projects[0].complete,undefined);
 assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});

test('完整台词允许10000字，保存时规范化首尾空白且相同内容不改计划',async t=>{
 const f=await fixture(t);const text='字'.repeat(10000);await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'  '+text+'  '});assert.equal((await f.read()).projects[0].dialogueText,text);
 await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'可规划的简短台词。'});const plan=await f.plan();
 const same=await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'  可规划的简短台词。  '});assert.equal(same.project.plan.id,plan.id);
});
