import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {createSingleVideoPlan,startSingleVideoWork,advanceSingleVideoWork,type SingleVideoDependencies} from '../electron/services/referenceSingleVideoWorkflow';
import {createReferenceDesktopBridge,type ReferenceDesktopBridgeDeps,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
import {createReferenceProvider} from '../electron/services/referenceProviderAdapter';
const audio={id:'audio',path:'D:/isolated/reference.wav',sha256:'a'.repeat(64),mimeType:'audio/wav'};
const narration=['先看额定载重8吨。','再看维护成本。'].join(String.fromCharCode(10));
const plan=(settings:Record<string,unknown>={})=>createSingleVideoPlan({id:'speech-plan',sourceShots:[{text:narration}],settings,bindings:{videoProtocol:'dashscope-happywan'},portraits:[{...audio,id:'person',mimeType:'image/png'}],backgrounds:[],referenceVideos:[],referenceAudio:audio});

test('三档语速保存为计划设置，并生成互不相同的独立表演指令',()=>{
 const directives={slow:'语速较慢',normal:'语速适中',fast:'语速较快'};const prompts=[];
 for(const [speechRate,expected] of Object.entries(directives)){const p=plan({speechRate});assert.equal((p.settings as any).speechRate,speechRate);assert.ok(p.prompt?.includes(expected));assert.ok(p.prompt?.includes('仅表演指令'));assert.equal(p.segmentCount,1);assert.equal(p.maxPaidOperations,1);prompts.push(p.prompt);}
 assert.equal(new Set(prompts).size,3);
});
test('未设置语速默认标准，不把不支持的倍率当作语速值',()=>{
 assert.equal((plan().settings as any).speechRate,'normal');assert.ok(plan().warnings.some(w=>w.includes('不是精确倍速')));
 for(const speechRate of ['',null,0,1.2,true,'1.2x','rapid',{},[]])assert.throws(()=>plan({speechRate}),e=>(e as any).code==='INVALID_SPEECH_RATE');
});
test('语速指令不进入台词或字幕，原生口播内容逐字保留',()=>{
 for(const speechRate of ['slow','normal','fast']){const p=plan({speechRate});assert.equal(p.segments[0].text,narration);assert.ok(p.prompt?.includes('字幕：'+JSON.stringify('先看额定载重8吨。')));assert.ok(p.prompt?.includes('字幕：'+JSON.stringify('再看维护成本。')));assert.equal(p.prompt?.includes('字幕：'+JSON.stringify('语速较慢')),false);assert.ok(p.prompt?.includes('不朗读、不作为字幕'));}
});
test('任务冻结所选语速和提示词，重启恢复旧任务时不补写新指令',async()=>{
 const p=plan({speechRate:'slow'}),work=startSingleVideoWork(p,'rate-task'),prompt=p.prompt;p.settings.speechRate='fast';p.prompt='不应替换原授权';assert.equal((work.settings as any).speechRate,'slow');assert.equal(work.plan.prompt,prompt);
 const legacy=JSON.parse(JSON.stringify(work));delete legacy.settings.speechRate;delete legacy.plan.settings.speechRate;legacy.plan.prompt='历史冻结提示词。';legacy.plan.promptPreview=legacy.plan.prompt;
 const calls:Record<string,unknown>[]=[];const deps:SingleVideoDependencies={save:async()=>{},assertCurrent:async()=>{},checkInputs:async()=>{},readAsset:async a=>'data:'+a.mimeType+';base64,eA==',materialize:async()=>({path:'D:/isolated/native.mp4',assetId:'local'}),finalize:async raw=>({outputPath:raw}),cloud:async r=>{calls.push(structuredClone(r));switch(r.op){case 'frame.register':case 'asset.register':return {assetId:'reference'};case 'shot.submit':return {shotId:'legacy-task'};case 'shot.poll':return {status:'succeeded',assetId:'native'};default:throw Error('unexpected '+r.op);}}};
 for(let i=0;i<12&&legacy.status==='running';i++)await advanceSingleVideoWork(legacy,deps);assert.equal(legacy.status,'succeeded');assert.equal(calls.filter(c=>c.op==='shot.submit').length,1);assert.equal(calls.find(c=>c.op==='shot.submit')?.prompt,'历史冻结提示词。');assert.equal(legacy.settings.speechRate,undefined);
});
test('供应商请求仅通过prompt引导语速，不新增speed或speech_rate参数',async()=>{
 const calls:any[]=[];const provider=createReferenceProvider({role:'video',protocol:'dashscope-happywan',endpoint:'https://ws-offline-native.cn-beijing.maas.aliyuncs.com',model:'happywan-test',apiKey:'offline-only'},async(_url,init)=>{calls.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({output:{task_id:'mock-rate'}}),{status:200});});const p=plan({speechRate:'fast'});
 await provider.submitShot({imageUrl:'data:image/png;base64,eA==',audioUrl:'data:audio/wav;base64,eA==',nativeAudio:true,durationSec:p.settings.durationSec,resolution:'720P',aspectRatio:'9:16',prompt:p.prompt,riskConfirmed:true});assert.equal(calls.length,1);assert.equal(calls[0].input.prompt,p.prompt);assert.ok(calls[0].input.prompt.includes('语速较快'));for(const key of ['speed','speech_rate','speechRate']){assert.equal(key in calls[0].parameters,false);assert.equal(key in calls[0],false);}assert.equal(calls[0].parameters.audio,true);assert.equal(calls[0].parameters.watermark,false);
});

async function fixture(t:TestContext){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'speech-rate-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});const calls:Record<string,unknown>[]=[];
 const deps:ReferenceDesktopBridgeDeps={root,listHistory:async()=>[],getHistory:async()=>undefined,exportVideo:async()=>{throw Error('must not compose');},completeMedia:{preflight:async()=>{},measureAudio:async()=>12,prepareFrame:async()=>{throw Error('must not generate frame');}},cloud:async(_owner,r)=>{calls.push(structuredClone(r));switch(r.op){case 'capabilities':return {singleVideoWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true},mediaHost:true,profileIds:{video:'frozen-video'}};case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};case 'consent.set':return {consent:{granted:r.granted===true}};case 'workflow.check':return {ready:true};default:throw Error('unexpected '+r.op);}}};
 const run=(r:ReferenceVideoRequest)=>createReferenceDesktopBridge(deps).run('owner',r);const ok=async(r:ReferenceVideoRequest)=>{const result=await run(r);assert.equal(result.success,true,result.error);return result.data as any;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 await ok({op:'assets.import',role:'portrait',files:[{name:'person.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII='}]});
 const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA='});const project=(await ok({op:'project.create',source:'text',content:narration})).project;
 const directory=(await fs.readdir(root,{withFileTypes:true})).find(item=>item.isDirectory())!.name;const file=path.join(root,directory,'reference-video.json');const read=async()=>JSON.parse(await fs.readFile(file,'utf8'));
 const plan=async(speechRate:unknown)=>(await ok({op:'project.plan',projectId:project.id,mode:'single-pass',referenceAudioId:sample.asset.id,settings:{durationSec:20,speechRate}})).plan;
 return {run,ok,project,calls,read,file,plan};
}
test('语速跟随已保存计划和任务跨桥实例恢复，启动时不能用新设置覆盖原授权',async t=>{
 const f=await fixture(t),p=await f.plan('fast');assert.equal(p.settings.speechRate,'fast');const restored=(await f.ok({op:'project.status',projectId:f.project.id})).project;assert.equal(restored.plan.settings.speechRate,'fast');
 const started=await f.ok({op:'project.start',projectId:f.project.id,planId:p.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true,settings:{speechRate:'slow'}});assert.equal(started.project.settings.speechRate,'fast');assert.equal((await f.read()).projects[0].complete.plan.settings.speechRate,'fast');assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});
test('规划后语速变化使旧授权失效，不启动收费任务',async t=>{
 const f=await fixture(t),p=await f.plan('slow');const data=await f.read();data.projects[0].planned.settings.speechRate='fast';await fs.writeFile(f.file,JSON.stringify(data));
 const start=await f.run({op:'project.start',projectId:f.project.id,planId:p.id,maxPaidOperations:1,costConfirmed:true,riskConfirmed:true});assert.equal(start.success,false);assert.equal((await f.read()).projects[0].complete,undefined);assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});
test('非法语速在规划时拒绝，不持久化计划或发起收费操作',async t=>{
 const f=await fixture(t);for(const speechRate of [null,'1.2x',false,{}]){const result=await f.run({op:'project.plan',projectId:f.project.id,mode:'single-pass',referenceAudioId:(await f.read()).assets.find((a:any)=>a.role==='recording').id,settings:{speechRate}});assert.equal(result.success,false);assert.equal(result.errorCode,'INVALID_SPEECH_RATE');}assert.equal((await f.read()).projects[0].planned,undefined);assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});
test('界面提供三档语速、保留恢复与新建重置路径，不宣称精确倍速',async()=>{
 const source=await fs.readFile(path.resolve('src/views/ReferenceVideoView.tsx'),'utf8');assert.ok(source.includes("aria-label='口播语速'"));assert.ok(source.includes('speechRate'));for(const word of ['较慢','标准','较快','不是精确倍速'])assert.ok(source.includes(word),word);assert.ok(source.includes('project?.plan?.settings'));assert.ok(source.includes('setSettings(DEFAULT_REFERENCE_SETTINGS)'));
});
