import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import {providerFailureFromResponse,safeProviderFailure} from '../electron/services/referenceProviderFailure';
import {createReferenceProvider} from '../electron/services/referenceProviderAdapter';
const requestId='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const profile={role:'video' as const,protocol:'dashscope-happywan' as const,endpoint:'https://ws-fixture.cn-beijing.maas.aliyuncs.com',model:'happywan',apiKey:'fixture-private-provider-key'};
const input={imageUrl:'https://example.com/i.png',audioUrl:'https://example.com/a.wav',resolution:'720P' as const,riskConfirmed:true,prompt:'fixture-private-narration'};
test('未知业务码可诊断但不能自动判为明确拒绝',()=>{
 const r=providerFailureFromResponse(400,{code:'Model.NotReadyForInference',message:'The model is not available.',request_id:requestId},true);assert.equal(r.providerCode,'Model.NotReadyForInference');assert.equal(r.providerMessage,'The model is not available.');assert.equal(r.disposition,'unknown');
});
test('嵌套错误结构保留说明而不保存其他正文',()=>{
 const r=providerFailureFromResponse(400,{error:{code:'model_not_supported',message:'Unsupported model: happywan',request_id:requestId},privateBody:'fixture-private-body'},true);assert.equal(r.providerCode,'model_not_supported');assert.equal(r.providerRequestId,requestId);assert.equal(r.providerMessage,'Unsupported model: happywan');assert.equal(JSON.stringify(r).includes('fixture-private-body'),false);
});
test('数字错误码不丢失且不能误判为明确拒绝',()=>{
 const r=providerFailureFromResponse(400,{code:10021,message:'Model service unavailable.',request_id:requestId},true);assert.equal(r.providerCode,'10021');assert.equal(r.disposition,'unknown');
});
test('说明脱敏密钥口播URL及本机路径，失败只请求一次',async()=>{
 let posts=0;const provider=createReferenceProvider(profile,async(_url,init)=>{assert.equal(init?.method,'POST');posts++;return new Response(JSON.stringify({code:'Model.NotReadyForInference',message:'model unavailable; '+profile.apiKey+'; Bearer reflected-token; '+input.prompt+'; https://example.com/a?token=secret; C:\Users\private\audio.wav',request_id:requestId}),{status:400});});
 await assert.rejects(()=>provider.submitShot(input),error=>{const r=(error as any).providerFailure;assert.equal(r.providerCode,'Model.NotReadyForInference');assert.match(r.providerMessage,/model unavailable/);const text=JSON.stringify(r);for(const v of [profile.apiKey,input.prompt,'reflected-token','https://','C:\\Users'])assert.equal(text.includes(v),false);return true;});assert.equal(posts,1);
});
test('反射到错误码中的密钥不能进入日志',async()=>{
 const provider=createReferenceProvider(profile,async()=>new Response(JSON.stringify({code:profile.apiKey,message:'Model request failed.',request_id:requestId}),{status:400}));await assert.rejects(()=>provider.submitShot(input),error=>{assert.equal((error as any).providerFailure?.providerCode,undefined);assert.equal(JSON.stringify((error as any).providerFailure).includes(profile.apiKey),false);return true;});
});
test('请求编号可从响应头安全后备读取',async()=>{
 const provider=createReferenceProvider(profile,async()=>new Response(JSON.stringify({code:'Model.AccessDenied',message:'Model access denied.'}),{status:400,headers:{'x-request-id':requestId}}));await assert.rejects(()=>provider.submitShot(input),error=>{assert.equal((error as any).providerFailure?.providerRequestId,requestId);return true;});
});
test('非JSON的HTTP错误仍保留状态与请求编号',async()=>{
 const provider=createReferenceProvider(profile,async()=>new Response('<html>fixture-private-server-body</html>',{status:400,headers:{'x-request-id':requestId}}));await assert.rejects(()=>provider.submitShot(input),error=>{const r=(error as any).providerFailure;assert.equal(r?.httpStatus,400);assert.equal(r?.providerRequestId,requestId);assert.equal(JSON.stringify(r).includes('fixture-private-server-body'),false);return true;});
});
test('安全说明长度有界且回读不接受任意响应字段',()=>{
 const r=safeProviderFailure({disposition:'unknown',httpStatus:400,providerCode:'model_not_supported',providerMessage:'model '+'x'.repeat(2000),body:'fixture-private-body',apiKey:'fixture-private-key'});assert.ok(r?.providerMessage);assert.ok(r.providerMessage.length<=512);assert.equal(JSON.stringify(r).includes('fixture-private-body'),false);assert.equal(JSON.stringify(r).includes('fixture-private-key'),false);
});

test('界面显示脱敏诊断且未知结果不提供补段重发',async()=>{
 const source=await fs.readFile(new URL('../src/views/ReferenceVideoView.tsx',import.meta.url),'utf8');
 const timeline=await fs.readFile(new URL('../src/components/reference/ReferenceProjectTimeline.tsx',import.meta.url),'utf8');
 for(const text of ['providerFailure?.providerMessage','providerRequestId','httpStatus','结果未确认，仅核查原请求；不会自动重发。'])assert.ok(timeline.includes(text),text);
 assert.equal(source.includes('duplicateRiskConfirmed:true'),false);assert.equal(source.includes('project.recover'),false);assert.equal(source.includes('已核对无可用结果，仅补当前段1次'),false);
});

test('说明中的额外凭据赋值同样脱敏',()=>{
 const r=providerFailureFromResponse(400,{message:'model unavailable; api_key=extra-private-value; access_token=other-private-value;'},true);assert.match(r.providerMessage||'',/model unavailable/);assert.equal(r.providerMessage?.includes('extra-private-value'),false);assert.equal(r.providerMessage?.includes('other-private-value'),false);
});
