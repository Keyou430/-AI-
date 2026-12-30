import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,type TestContext} from 'node:test';
import {validateNativeSingleVideoProfile} from '../electron/services/referenceProviderAdapter';
import {ReferenceCloudService} from '../electron/services/referenceModelRuntime';
import {referenceProfileId} from '../electron/services/referenceProviderRouting';
import {callConfiguredReference} from '../electron/services/referenceCloudClient';
import {createReferenceDesktopBridge,type ReferenceVideoRequest} from '../electron/services/referenceDesktopBridge';
const valid='https://ws-offline-123.cn-beijing.maas.aliyuncs.com';
const invalid='https://dashscope.aliyuncs.com';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1sAAAAASUVORK5CYII=';
const wav='UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
async function fixture(t:TestContext,endpoint=valid){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-endpoint-'));
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});
 const owner='endpoint-offline-test';let networkCalls=0;
 const grant={granted:true,noticeVersion:'test',purpose:'offline validation',updatedAt:new Date(0).toISOString()};
 await fs.writeFile(path.join(root,'reference-cloud.json'),JSON.stringify({version:1,consents:{[owner]:{voice:grant,portrait:grant}},assets:{},voices:{},shots:{},idempotency:{[owner+':already-submitted']:{ownerId:owner,op:'shot.submit',fingerprint:'offline-fixture',status:'pending'}}}));
 const profile={role:'video' as const,protocol:'dashscope-happywan' as const,endpoint,model:'happywan',apiKey:'offline-key-not-real'};
 const id=referenceProfileId(profile),routing={active:{voice:'',frame:'',video:id},profiles:{[id]:profile}};
 const runtime=new ReferenceCloudService({dataDirectory:root,mediaHost:{configured:true,put:(_owner,_scope,data)=>data,revoke:()=>{}},providerFetch:async()=>{networkCalls++;throw Error('Network forbidden');}});
 const bridge=createReferenceDesktopBridge({root:path.join(root,'desktop'),listHistory:async()=>[],getHistory:async()=>undefined,cloud:async(_owner,request)=>runtime.execute(owner,request,routing),exportVideo:async()=>{throw Error('No composition');},completeMedia:{preflight:async()=>{},measureAudio:async()=>8,prepareFrame:async()=>{throw Error('No frame generation');}}});
 const run=(request:ReferenceVideoRequest)=>bridge.run(owner,request);
 const ok=async(request:ReferenceVideoRequest)=>{const result=await run(request);assert.equal(result.success,true,result.error);return result.data as any;};
 const prepareProject=async()=>{
  await ok({op:'state',mode:'single-pass'});
  await ok({op:'assets.import',role:'portrait',files:[{name:'offline.png',type:'image/png',data:png}]});
  const sample=await ok({op:'assets.record',mimeType:'audio/wav',data:wav});
  const {project}=await ok({op:'project.create',source:'text',content:'一段完整口播。'});
  return {projectId:project.id,referenceAudioId:sample.asset.id};
 };
 return {runtime,routing,id,owner,run,ok,prepareProject,get networkCalls(){return networkCalls;}};
}

test('真实ws格式及其他合法业务空间标签不要求workspace前缀',()=>{
 for(const workspace of ['ws-offline-123','workspace-offline','project42','a'])for(const region of ['cn-beijing','ap-southeast-1','ap-northeast-1'])for(const suffix of ['','/','/api/v1','/api/v1/']){
  assert.doesNotThrow(()=>validateNativeSingleVideoProfile({protocol:'dashscope-happywan',endpoint:`https://${workspace}.${region}.maas.aliyuncs.com${suffix}`}));
 }
});
test('错误域名、路径、协议及敏感URL只返回本地校验码，不反射输入',()=>{
 const rejected=[invalid,'not-a-url','http://ws-test.cn-beijing.maas.aliyuncs.com','https://ws-test.cn-beijing.maas.aliyuncs.com:444','https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1','https://ws-test.cn-beijing.maas.aliyuncs.com.evil.example','https://-ws.cn-beijing.maas.aliyuncs.com','https://ws-.cn-beijing.maas.aliyuncs.com','https://'+('a'.repeat(64))+'.cn-beijing.maas.aliyuncs.com','https://user:private-fixture@ws-test.cn-beijing.maas.aliyuncs.com','https://ws-test.cn-beijing.maas.aliyuncs.com?token=private-fixture'];
 for(const endpoint of rejected)assert.throws(()=>validateNativeSingleVideoProfile({protocol:'dashscope-happywan',endpoint}),error=>{assert.equal((error as any).code,'INVALID_HAPPYWAN_ENDPOINT');assert.equal(String(error).includes('private-fixture'),false);assert.equal(String(error).includes('requestId'),false);return true;});
 assert.throws(()=>validateNativeSingleVideoProfile({protocol:'dashscope-wan-s2v',endpoint:valid}),error=>{assert.equal((error as any).code,'SINGLE_VIDEO_PROTOCOL_REQUIRED');return true;});
});
test('运行器保留本地校验错误，不伪装为供应商结果未知',async t=>{
 const f=await fixture(t,invalid);const result=await f.runtime.execute(f.owner,{op:'workflow.check',mode:'single-pass',videoProfileId:f.id},f.routing);assert.equal(result.success,false);if(!result.success){assert.equal(result.error.code,'INVALID_HAPPYWAN_ENDPOINT');assert.match(result.error.message,/HappyWan/);assert.equal(result.error.message.includes('未确认成功'),false);assert.equal(result.error.message.includes('requestId'),false);}assert.equal(f.networkCalls,0);
});
test('能力检查复用同一校验：ws域名就绪、通用域名返回明确配置错误',async t=>{
 for(const [endpoint,ready]of [[valid,true],[invalid,false]] as const){const f=await fixture(t,endpoint);const response=await f.runtime.execute(f.owner,{op:'capabilities',mode:'single-pass'},f.routing);assert.equal(response.success,true);if(response.success){assert.equal(response.data.singleVideoReady,ready);if(!ready)assert.equal((response.data.singleVideoError as any).code,'INVALID_HAPPYWAN_ENDPOINT');}assert.equal(f.networkCalls,0);}
});
test('桌面状态不再把非法Endpoint标记为模型配置完整',async t=>{
 const f=await fixture(t,invalid);const state=await f.ok({op:'state',mode:'single-pass'});assert.equal(state.completeConfigured,false);assert.equal(state.configured,false);assert.ok(state.configurationIssues.some((message:string)=>message.includes('HappyWan')));assert.equal(state.serviceError,undefined);assert.equal(f.networkCalls,0);
});
test('合法ws地址可完成整片规划，不登记音色、不提交收费视频',async t=>{
 const f=await fixture(t);const state=await f.ok({op:'state',mode:'single-pass'});assert.equal(state.completeConfigured,true);const inputs=await f.prepareProject();const result=await f.ok({op:'project.plan',...inputs,mode:'single-pass',settings:{durationSec:-1}});assert.equal(result.plan.maxPaidOperations,1);assert.equal(result.plan.mode,'single-pass');assert.equal(result.project.task,undefined);assert.equal(f.networkCalls,0);
});
test('非法地址整片规划返回原始本地错误码，且不创建收费任务',async t=>{
 const f=await fixture(t,invalid);const inputs=await f.prepareProject();const result=await f.run({op:'project.plan',...inputs,mode:'single-pass',settings:{durationSec:-1}});assert.equal(result.success,false);assert.equal(result.errorCode,'INVALID_HAPPYWAN_ENDPOINT');assert.match(result.error!,/HappyWan/);const state=await f.ok({op:'project.status',projectId:inputs.projectId});assert.equal(state.project.task,undefined);assert.equal(f.networkCalls,0);
});
test('当前配置不就绪仍可只读核查原requestId，不影响防重发恢复',async t=>{
 const f=await fixture(t,invalid);const result=await callConfiguredReference(async request=>{const r=await f.runtime.execute(f.owner,request,f.routing);if(!r.success)throw Error(r.error.message);return r.data;},{op:'request.status',requestId:'already-submitted',mode:'single-pass'},f.routing);assert.equal(result.requestState,'pending');assert.equal(f.networkCalls,0);
});
