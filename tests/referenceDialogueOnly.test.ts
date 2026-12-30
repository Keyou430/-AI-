import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import type {DBHistoryRecord} from '../electron/db/sqliteService';
import {referenceHistoryItem} from '../electron/services/referenceHistoryView';
import {createReferenceDesktopBridge, type ReferenceDesktopBridgeDeps, type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
import {createSingleVideoPlan} from '../electron/services/referenceSingleVideoWorkflow';
import {parseGeneratedScript} from '../src/lib/scriptParser';

const first='知识库卖点：额定载重8吨，支持按需定制。';
const second='第二行继续介绍售后服务。';
const ending='欢迎咨询具体方案。';
const script=[
 '【分镜脚本总览】共2个镜头，总时长20秒',
 '【镜头1 | 0-8秒】',
 '▪️声音内容：口播：'+first, second,
 '▪️人员动作分工：ACTION_NOT_NARRATION 人物拿起产品。',
 '▪️运镜与拍摄执行标准：CAMERA_NOT_NARRATION 缓慢推进。',
 '——————',
 '【镜头2 | 8-20秒】',
 '▪️人员动作分工：ACTION_END 人物示范。',
 '▪️运镜与拍摄执行标准：CAMERA_END 固定近景。',
 '▪️声音内容：'+ending,
].join(String.fromCharCode(10));
function history():DBHistoryRecord {
 return {id:'dialogue-history',platform:'douyin',sourceUrl:'manual-input',title:'台词导入',createdAt:'2026-12-29T00:00:00.000Z',durationSec:20,userCameraWork:'CAMERA_NOT_NARRATION',originalTranscript:'ORIGINAL_UNUSED',visualSummary:'SOURCE_VISUAL_UNUSED',rawGeneratedScript:script,parsedStructure:parseGeneratedScript(script),refinementHistory:[{id:'snapshot-1',round:1,instruction:'二创完成',timestamp:'',scriptSnapshot:script}],conversationMessages:[]};
}

test('历史快照保留多行台词，并在动作和运镜栏目之前停止',()=>{
 const current=referenceHistoryItem(history());
 const shots=current.snapshots[0].parsedStructure.shots;
 assert.equal(shots[0].audioContent,'口播：'+first+String.fromCharCode(10)+second);
 assert.equal(shots[1].audioContent,ending);
 assert.equal(shots[0].audioContent.includes('ACTION_NOT_NARRATION'),false);
 assert.equal(shots[1].audioContent.includes('——————'),false);
});

test('历史快照兼容口播台词和台词栏目、CRLF与空声音，不猜测动作内容',()=>{
 for(const label of ['口播台词','台词']){
  const row=history();
  row.refinementHistory[0].scriptSnapshot=['【镜头1 | 0-8秒】',label+'：'+first,second,'人员动作分工：ACTION_NOT_NARRATION','【镜头2 | 8-20秒】','人员动作分工：无口播动作'].join(String.fromCharCode(13,10));
  const shots=referenceHistoryItem(row).snapshots[0].parsedStructure.shots;
  assert.equal(shots[0].audioContent,first+String.fromCharCode(13,10)+second);
  assert.equal(shots[1].audioContent,'');
 }
});

function makePlan(sourceShots:Array<{text:string;scene?:string;title?:string}>){
 const image={id:'portrait',path:'D:/test/portrait.png',mimeType:'image/png',sha256:'image'};
 return createSingleVideoPlan({id:'dialogue-only',sourceShots,settings:{durationSec:20,subtitleKeywords:['8吨']},bindings:{videoProtocol:'dashscope-happywan'},portraits:[image],backgrounds:[],referenceVideos:[],referenceAudio:{...image,id:'voice',mimeType:'audio/wav'},storyboardPrompt:'STORYBOARD_PROMPT_UNUSED'});
}

test('只合并台词正文：移除口播标签，跳过环境音和空段，不传标题场景或分镜提示词',()=>{
 const plan=makePlan([{text:' 口播：'+first+String.fromCharCode(10)+second,scene:'SCENE_UNUSED',title:'TITLE_UNUSED'},{text:'仅环境音：AMBIENT_UNUSED'},{text:'  ',scene:'EMPTY_SCENE_UNUSED'},{text:ending}]);
 assert.equal(plan.segments[0].text,first+String.fromCharCode(10)+second+String.fromCharCode(10)+ending);
 assert.equal(plan.storyboardCount,2);
 assert.equal(plan.segmentCount,1);assert.equal(plan.maxPaidOperations,1);
 for(const metadata of ['SCENE_UNUSED','TITLE_UNUSED','STORYBOARD_PROMPT_UNUSED','AMBIENT_UNUSED','EMPTY_SCENE_UNUSED','提示词分镜：','口播：'+first])assert.equal(plan.prompt!.includes(metadata),false,metadata);
 assert.ok(plan.prompt!.includes('原生'));assert.ok(plan.nativeSubtitleKeywords?.includes('8吨'));assert.ok(plan.nativeSubtitleKeywords?.every(word=>plan.segments[0].text.includes(word)));
});

test('没有可朗读台词时拒绝规划，不能把纯场景或环境音当台词',()=>{
 for(const sourceShots of [[{text:'',scene:'人物走动'}],[{text:'仅环境音：机器声'}],[{text:'口播：  '}],[]])assert.throws(()=>makePlan(sourceShots),/台词/);
});

async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'reference-dialogue-only-'));
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});
 const calls:Record<string,unknown>[]=[];let composeCalls=0;
 const row=history();
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[referenceHistoryItem(row)],getHistory:async()=>referenceHistoryItem(row),
  completeMedia:{preflight:async()=>{},measureAudio:async()=>12,prepareFrame:async()=>{throw Error('must not generate frame');}},
  exportVideo:async()=>{composeCalls++;throw Error('must not compose');},chooseExport:async()=>path.join(root,'saved','complete.mp4'),
  cloud:async(_owner,r)=>{calls.push({...r});switch(r.op){
   case 'capabilities':return {singleVideoWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true},mediaHost:true,profileIds:{video:'frozen-video'}};
   case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};
   case 'consent.set':return {consent:{granted:r.granted===true}};
   case 'workflow.check':return {ready:true};
   case 'frame.register':return {assetId:'frame'};
   case 'asset.register':return {assetId:'audio'};
   case 'shot.submit':return {shotId:'one-video'};
   case 'shot.poll':return {status:'succeeded',assetId:'video'};
   case 'asset.get':return {content:'data:video/mp4;base64,'+Buffer.from('NATIVE_VIDEO_AUDIO').toString('base64')};
   default:throw Error('unexpected '+r.op);
  }}
 };
 const ok=async(r:ReferenceVideoRequest)=>{const result=await createReferenceDesktopBridge(deps).run('owner',r);assert.equal(result.success,true,result.error);return result.data as any;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 await ok({op:'assets.import',role:'portrait',files:[{name:'person.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII='}]});
 const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA='});
 return {ok,calls,sample,get composeCalls(){return composeCalls;}};
}

test('工作台当前稿和指定快照传入相同完整台词，单次生成且原片直接保存',async t=>{
 const f=await fixture(t);const plans:any[]=[];const projects:any[]=[];
 for(const snapshotId of [undefined,'snapshot-1']){
  const p=(await f.ok({op:'project.create',source:'history',scriptId:'dialogue-history',snapshotId})).project;
  const result=await f.ok({op:'project.plan',projectId:p.id,mode:'single-pass',referenceAudioId:f.sample.asset.id,settings:{durationSec:20}});
  for(const expected of [first,second,ending])assert.ok(result.plan.promptPreview.includes(expected),expected);
  for(const excluded of ['ORIGINAL_UNUSED','SOURCE_VISUAL_UNUSED','ACTION_NOT_NARRATION','CAMERA_NOT_NARRATION','0-8秒'])assert.equal(result.plan.promptPreview.includes(excluded),false,excluded);
  plans.push(result.plan);projects.push(p);
 }
 assert.equal(plans[0].promptPreview,plans[1].promptPreview);
 await f.ok({op:'project.start',projectId:projects[0].id,planId:plans[0].id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});
 let completed:any;for(let i=0;i<10;i++){completed=(await f.ok({op:'project.advance',projectId:projects[0].id})).project;if(completed.completeReady)break;}
 assert.equal(completed.completeReady,true);assert.equal(completed.generatedVideoCount,1);
 const submit=f.calls.filter(c=>c.op==='shot.submit');assert.equal(submit.length,1);assert.equal(submit[0].prompt,plans[0].promptPreview);assert.equal(f.composeCalls,0);
 const saved=await f.ok({op:'project.export',projectId:projects[0].id,format:'mp4',generated:true});
 assert.equal(await fs.readFile(saved.download,'utf8'),'NATIVE_VIDEO_AUDIO');
});

test('数字人台词编辑界面不再提供会被忽略的分镜标题和运镜输入',async()=>{
 const source=await fs.readFile(path.resolve('src/views/ReferenceVideoView.tsx'),'utf8');
 assert.equal(source.includes("name='scene'"),false);assert.equal(source.includes("name='title'"),false);
 assert.ok(source.includes('保存台词'));assert.ok(source.includes('填写需要讲述的完整台词'));
});
