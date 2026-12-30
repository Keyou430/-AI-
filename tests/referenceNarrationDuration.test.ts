import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {createSingleVideoPlan,startSingleVideoWork,advanceSingleVideoWork,type SingleVideoDependencies} from '../electron/services/referenceSingleVideoWorkflow';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
import {createReferenceProvider} from '../electron/services/referenceProviderAdapter';
const asset={id:'audio',path:'D:/isolated/voice.wav',sha256:'a'.repeat(64),mimeType:'audio/wav'};
const narration='台'.repeat(120)+'。';
function plan(text=narration,settings:Record<string,unknown>={},sampleSec=15){return createSingleVideoPlan({id:'narration-plan',sourceShots:[{text}],settings,bindings:{videoProtocol:'dashscope-happywan'},portraits:[{...asset,id:'portrait',mimeType:'image/png'}],backgrounds:[],referenceVideos:[],referenceAudio:{...asset,durationMs:sampleSec*1000} as any});}

test('新默认使用官方智能时长，朗读估算仅作提醒并保留快照',()=>{
 const p=plan(undefined,{durationSec:-1});assert.equal(p.settings.durationSec,-1);assert.equal((p.settings as any).durationMode,'auto');assert.equal((p as any).narrationTiming.version,1);assert.ok((p as any).narrationTiming.recommendedDurationSec>15);assert.equal(p.segmentCount,1);assert.equal(p.maxPaidOperations,1);
});
test('样音2秒、15秒或45秒不会改变同一份台词的视频时间预算',()=>{
 const plans=[2,15,45].map(seconds=>plan(undefined,{},seconds));assert.equal(plans[0].settings.durationSec,-1);for(const p of plans.slice(1)){assert.equal(p.settings.durationSec,plans[0].settings.durationSec);assert.deepEqual((p as any).narrationTiming,(plans[0] as any).narrationTiming);}
});
test('台词越长预估越长，较慢比标准需要更长，较快不冒充精确倍率',()=>{
 const lengths=[20,60,120].map(n=>plan('字'.repeat(n)).narrationTiming!.recommendedDurationSec);assert.ok(lengths[0]<lengths[1]&&lengths[1]<lengths[2]);const slow=plan(undefined,{speechRate:'slow'}),normal=plan(),fast=plan(undefined,{speechRate:'fast'});assert.ok(slow.narrationTiming!.recommendedDurationSec>normal.narrationTiming!.recommendedDurationSec);assert.ok(normal.narrationTiming!.recommendedDurationSec>fast.narrationTiming!.recommendedDurationSec);assert.equal(normal.segments[0].text,narration);
});
test('提示词明确视频总时长及样音只参考音色，不采用样音时长',()=>{
 const p=plan();assert.ok(p.prompt?.includes('视频时长由模型按完整台词智能安排'));assert.ok(p.prompt?.includes('不采用样音时长'));assert.ok(p.prompt?.includes('仅用于本人音色'));assert.ok(p.prompt?.includes('不为赶时长加速'));assert.equal(p.segments[0].text,narration);assert.ok(p.prompt?.includes('字幕：'+JSON.stringify(narration)));
});
test('合法手动时长低于估算仍保留用户选择，不截字或拆段',()=>{
 assert.equal(plan('好',{durationMode:'manual',durationSec:2}).settings.durationSec,2);assert.equal(plan(undefined,{durationMode:'manual',durationSec:15}).settings.durationSec,15);const p=plan(undefined,{durationMode:'manual',durationSec:45});assert.equal(p.settings.durationSec,45);assert.equal((p.settings as any).durationMode,'manual');const auto=plan(undefined,{durationMode:'narration',durationSec:15});assert.ok(auto.settings.durationSec!>15);
});
test('非法时长模式、非整数和手动-1均拒绝，不静默回退',()=>{
 for(const durationMode of ['unknown',null,1,{}])assert.throws(()=>plan(undefined,{durationMode}),e=>(e as any).code==='INVALID_DURATION_MODE');for(const durationSec of [null,0,1,1.5,46,Infinity])assert.throws(()=>plan(undefined,{durationSec}),/时长/);assert.throws(()=>plan(undefined,{durationMode:'manual',durationSec:-1}),/时长/);
});
test('估算超过45秒仍允许合法请求，不截台词、不加速、不自动拆段',()=>{
 for(const settings of [{},{durationSec:45},{durationMode:'narration',speechRate:'slow'}]){const p=plan('长'.repeat(240),settings);assert.equal(p.segments[0].text,'长'.repeat(240));assert.ok(p.narrationTiming!.recommendedDurationSec>45);assert.ok(p.settings.durationSec===-1||p.settings.durationSec===45);};assert.throws(()=>plan('长'.repeat(26000)),e=>(e as any).code==='SINGLE_PROMPT_TOO_LONG');
});
test('数字、小数、百分比、英文和标点留出可解释的朗读与停顿预算',()=>{
 const text='2026年，负载12.5%，AI产品每月发布3条视频。';const p=plan(text);assert.ok((p as any).narrationTiming.speechUnits>text.replace(/[^0-9一-鿿]/g,'').length);assert.ok((p as any).narrationTiming.estimatedSpeechSec>0);assert.equal(p.segments[0].text,text);assert.throws(()=>plan('……！！'),e=>(e as any).code==='INVALID_NARRATION');const plain=plan('设备正常运行'),paused=plan('设备，正常。运行！');assert.ok((paused as any).narrationTiming.estimatedSpeechSec>(plain as any).narrationTiming.estimatedSpeechSec);
});
test('45秒估算边界前后只改变风险预估，不改变合法智能时长',()=>{
 let boundary=0;for(let n=120;n<230;n++){if(plan('字'.repeat(n)).narrationTiming!.recommendedDurationSec===45)boundary=n;}assert.ok(boundary>0);assert.equal(plan('字'.repeat(boundary)).settings.durationSec,-1);assert.ok(plan('字'.repeat(boundary+1)).narrationTiming!.recommendedDurationSec>45);assert.equal(plan('字'.repeat(boundary+1)).settings.durationSec,-1);
});
test('真实适配器收到明确duration，样音仍仅作为reference_audio，正文未变',async()=>{
 const calls:any[]=[];const p=plan();const provider=createReferenceProvider({role:'video',protocol:'dashscope-happywan',endpoint:'https://ws-offline-native.cn-beijing.maas.aliyuncs.com',model:'happywan',apiKey:'offline-only'},async(_url,init)=>{calls.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({output:{task_id:'duration-task'}}),{status:200});});await provider.submitShot({imageUrl:'data:image/png;base64,eA==',audioUrl:'data:audio/wav;base64,eA==',nativeAudio:true,durationSec:p.settings.durationSec,resolution:'720P',aspectRatio:'9:16',prompt:p.prompt,riskConfirmed:true});assert.equal(calls.length,1);assert.equal(calls[0].parameters.duration,p.settings.durationSec);assert.equal(calls[0].parameters.duration,-1);assert.equal(calls[0].input.prompt,p.prompt);assert.equal(calls[0].input.media[1].type,'reference_audio');assert.equal(calls[0].parameters.audio,true);assert.equal(calls[0].parameters.watermark,false);
});
test('历史已冻结的-1任务继续原参数，不重新估算、不扩大授权',async()=>{
 const p=plan();delete (p as any).narrationTiming;delete (p.settings as any).durationMode;p.settings.durationSec=-1;p.prompt='历史冻结提示词';p.promptPreview=p.prompt;const work=startSingleVideoWork(p,'legacy-duration');const calls:Record<string,unknown>[]=[];const deps:SingleVideoDependencies={save:async()=>{},assertCurrent:async()=>{},checkInputs:async()=>{},readAsset:async a=>'data:'+a.mimeType+';base64,eA==',materialize:async()=>({path:'D:/isolated/native.mp4',assetId:'native'}),finalize:async raw=>({outputPath:raw}),cloud:async r=>{calls.push({...r});switch(r.op){case 'frame.register':case 'asset.register':return {assetId:'reference'};case 'shot.submit':return {shotId:'legacy'};case 'shot.poll':return {status:'succeeded',assetId:'video'};default:throw Error('unexpected '+r.op);}}};for(let i=0;i<12&&work.status==='running';i++)await advanceSingleVideoWork(work,deps);assert.equal(work.status,'succeeded');const submits=calls.filter(c=>c.op==='shot.submit');assert.equal(submits.length,1);assert.equal(submits[0].durationSec,-1);assert.equal(submits[0].prompt,'历史冻结提示词');assert.equal(work.maxPaidOperations,1);
});

async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'narration-duration-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});let sampleDuration=15;const calls:Record<string,unknown>[]=[];
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[],getHistory:async()=>undefined,exportVideo:async()=>{throw Error('must not compose');},completeMedia:{preflight:async()=>{},measureAudio:async()=>sampleDuration,prepareFrame:async()=>{throw Error('must not create frame');}},cloud:async(_owner,r)=>{calls.push({...r});switch(r.op){case 'capabilities':return {singleVideoWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true},mediaHost:true,profileIds:{video:'frozen'}};case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};case 'consent.set':return {consent:{granted:r.granted===true}};case 'workflow.check':return {ready:true};default:throw Error('unexpected '+r.op);}}};
 const run=(r:ReferenceVideoRequest)=>createReferenceDesktopBridge(deps).run('owner',r);const ok=async(r:ReferenceVideoRequest)=>{const result=await run(r);assert.equal(result.success,true,result.error);return result.data as any;};await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});await ok({op:'assets.import',role:'portrait',files:[{name:'person.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII='}]});const audio=(await ok({op:'assets.record',mimeType:'audio/wav',data:'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA='})).asset;const project=(await ok({op:'project.create',source:'text',content:narration})).project;const directory=(await fs.readdir(root,{withFileTypes:true})).find(x=>x.isDirectory())!.name;const file=path.join(root,directory,'reference-video.json');const read=async()=>JSON.parse(await fs.readFile(file,'utf8'));const request=(settings:Record<string,unknown>={})=>({op:'project.plan' as const,projectId:project.id,mode:'single-pass',referenceAudioId:audio.id,settings});return {run,ok,project,read,file,request,calls,setSampleDuration:(s:number)=>{sampleDuration=s;}};
}
test('桌面桥保存时长估算和模式；重新测量不同样音时长不会改变视频预算',async t=>{
 const f=await fixture(t);const first=await f.ok(f.request());assert.equal(first.plan.settings.durationSec,-1);assert.ok(first.plan.narrationTiming);f.setSampleDuration(30);const next=await f.ok(f.request());assert.equal(next.plan.settings.durationSec,first.plan.settings.durationSec);assert.deepEqual(next.plan.narrationTiming,first.plan.narrationTiming);const restored=(await f.ok({op:'project.status',projectId:f.project.id})).project;assert.equal(restored.plan.settings.durationMode,'auto');assert.deepEqual(restored.plan.narrationTiming,first.plan.narrationTiming);await f.ok({op:'project.start',projectId:f.project.id,planId:next.plan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});assert.equal((await f.read()).projects[0].complete.settings.durationSec,next.plan.settings.durationSec);assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});
test('估算时长不足或超长不拦截，非法官方时长仍在收费前失败',async t=>{
 const f=await fixture(t);const short=await f.run(f.request({durationMode:'manual',durationSec:15}));assert.equal(short.success,true,short.error);await f.ok({op:'project.dialogue.update',projectId:f.project.id,dialogueText:'字'.repeat(240)});const long=await f.run(f.request());assert.equal(long.success,true,long.error);const invalid=await f.run(f.request({durationMode:'manual',durationSec:46}));assert.equal(invalid.success,false);assert.equal((await f.read()).projects[0].complete,undefined);assert.equal(f.calls.some(c=>['shot.submit','shot.audio'].includes(String(c.op))),false);
});
test('规划后的明确秒数改变使旧授权失效',async t=>{
 const f=await fixture(t);const {plan}=await f.ok(f.request());const data=await f.read();data.projects[0].planned.settings.durationSec++;await fs.writeFile(f.file,JSON.stringify(data));const result=await f.run({op:'project.start',projectId:f.project.id,planId:plan.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});assert.equal(result.success,false);assert.equal((await f.read()).projects[0].complete,undefined);
});
test('界面明确按台词估算并展示预估，不再把智能时长当作足够朗读时间',async()=>{
 const source=await fs.readFile(path.resolve('src/views/ReferenceVideoView.tsx'),'utf8');assert.ok(source.includes('预计口播约'));assert.ok(source.includes('（估算）'));assert.ok(source.includes('narrationTiming'));assert.equal(source.includes('>智能（最长45秒）</option>'),false);
});
