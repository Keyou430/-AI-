import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createReferenceProvider} from '../electron/services/referenceProviderAdapter';
const base={role:'video' as const,protocol:'dashscope-happywan' as const,endpoint:'https://ws-offline-native.cn-beijing.maas.aliyuncs.com',model:'happywan-test',apiKey:'test-only'};
for(const durationSec of [-1,45]) test('原生整片关闭可见水印并保留时长、统一比例和所有素材 '+durationSec,async()=>{
 const calls:Record<string,unknown>[]=[];
 const provider=createReferenceProvider(base,async(_url,init)=>{calls.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({output:{task_id:'one-video'}}),{status:200});});
 await provider.submitShot({imageUrl:'data:image/png;base64,eA==',audioUrl:'data:audio/wav;base64,eA==',referenceImageDataUrls:['data:image/png;base64,eA=='],nativeAudio:true,durationSec,resolution:'720P',aspectRatio:'9:16',prompt:'完整台词与所有分镜',riskConfirmed:true});
 assert.equal(calls.length,1);const body=calls[0] as any;assert.equal(body.parameters.duration,durationSec);assert.equal(body.parameters.audio,true);assert.equal(body.parameters.watermark,false);assert.equal(body.parameters.ratio,'9:16');assert.equal(body.input.media.length,3);assert.equal(body.input.prompt,'完整台词与所有分镜');
});
test('错误原生域名、时长或协议在任何网络请求前拒绝',async()=>{
 let calls=0;const transport=async()=>{calls++;throw Error('must not request');};
 for(const override of [{endpoint:'https://dashscope.aliyuncs.com'},{endpoint:base.endpoint+'/compatible-mode/v1'},{protocol:'dashscope-wan-s2v' as const}]){const p=createReferenceProvider({...base,...override},transport);await assert.rejects(p.submitShot({nativeAudio:true,imageUrl:'x',audioUrl:'x',resolution:'720P',durationSec:45,riskConfirmed:true}),/HappyWan|专属|Endpoint/);}
 const p=createReferenceProvider(base,transport);for(const durationSec of [0,1,1.5,46,Infinity])await assert.rejects(p.submitShot({nativeAudio:true,imageUrl:'x',audioUrl:'x',resolution:'720P',durationSec,riskConfirmed:true}),/时长/);assert.equal(calls,0);
});

// 使用真实运行器与路由握手、伪造供应商响应，验证并非只有独立适配器可用。
test('运行器本地登记参考音频且不依赖TTS，单个请求跨重启仍幂等',async t=>{
 const fs=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const {ReferenceCloudService}=await import('../electron/services/referenceModelRuntime');const {referenceProfileId}=await import('../electron/services/referenceProviderRouting');const {callConfiguredReference}=await import('../electron/services/referenceCloudClient');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'single-runtime-'));t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await fs.rm(root,{recursive:true,force:true});});
 const granted={granted:true,noticeVersion:'test',purpose:'offline',updatedAt:new Date(0).toISOString()};
 await fs.writeFile(path.join(root,'reference-cloud.json'),JSON.stringify({version:1,consents:{owner:{voice:granted,portrait:granted}},assets:{},voices:{},shots:{},idempotency:{}}));
 const id=referenceProfileId(base),routing={active:{voice:'',frame:'',video:id},profiles:{[id]:base}};let requests=0;
 const options={dataDirectory:root,mediaHost:{configured:true,put:(_owner:string,_scope:unknown,data:string)=>data,revoke:()=>{}},providerFetch:async(_url:unknown,init?:RequestInit)=>{requests++;const body=JSON.parse(String(init?.body));assert.equal(body.parameters.watermark,false);assert.equal(body.parameters.audio,true);assert.equal(body.parameters.duration,-1);return new Response(JSON.stringify({output:{task_id:'single-real-runtime'}}),{status:200});}};
 const execute=async(request:Record<string,unknown>)=>callConfiguredReference(async payload=>{const result=await new ReferenceCloudService(options).execute('owner',payload,routing);if(!result.success)throw Error(result.error.message);return result.data;},request,routing);
 const image=await execute({op:'frame.register',mode:'single-pass',requestId:'frame',dataUrl:'data:image/png;base64,eA=='});
 const audio=await execute({op:'asset.register',mode:'single-pass',requestId:'audio',dataUrl:'data:audio/wav;base64,eA=='});
 await execute({op:'workflow.check',mode:'single-pass',videoProfileId:id});
 const input={op:'shot.submit',mode:'single-pass',nativeAudio:true,requestId:'single',costConfirmed:true,riskConfirmed:true,frameAssetId:image.assetId,audioAssetId:audio.assetId,profileId:id,referenceImageDataUrls:[],durationSec:-1,resolution:'720P',aspectRatio:'9:16',prompt:'完整台词和所有分镜'};
 const first=await execute(input),second=await execute(input);assert.equal(first.shotId,second.shotId);assert.equal(requests,1);
 const data=JSON.parse(await fs.readFile(path.join(root,'reference-cloud.json'),'utf8'));assert.equal(Object.keys(data.voices).length,0);assert.equal(Object.keys(data.shots).length,1);
});
