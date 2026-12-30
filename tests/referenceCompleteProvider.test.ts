import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createReferenceProvider} from '../electron/services/referenceProviderAdapter';
import {generateReferenceFrame} from '../electron/services/referenceFrame';
import {ReferenceCloudService,type ReferenceProvider} from '../electron/services/referenceModelRuntime';
test('HappyWan明确传画幅和覆盖口播长度的整数秒，不依赖adaptive',async()=>{
 const bodies:any[]=[];const provider=createReferenceProvider({role:'video',protocol:'dashscope-happywan',endpoint:'https://dashscope.aliyuncs.com',model:'happywan-fixture',apiKey:'fixture-only'},async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({output:{task_id:'task'}}),{headers:{'content-type':'application/json'}});});
 await provider.submitShot({imageUrl:'https://example.com/image.png',audioUrl:'https://example.com/audio.wav',resolution:'720P',aspectRatio:'9:16',durationSec:3.2,riskConfirmed:true});
 assert.equal(bodies[0].parameters.ratio,'9:16');assert.equal(bodies[0].parameters.duration,4);
});
test('生图请求按项目画幅传size，无规格老请求保持兼容',async()=>{let body:any;await generateReferenceFrame({imageDataUrls:['data:image/png;base64,aW1hZ2U='],prompt:'固定人物母版',apiKey:'fixture-only',baseUrl:'https://dashscope.aliyuncs.com',aspectRatio:'9:16'},{fetch:async(_url,init)=>{body=JSON.parse(String(init?.body));return new Response(JSON.stringify({output:{choices:[{message:{content:[{image:'https://example.com/frame.png'}]}}]}}),{headers:{'content-type':'application/json'}});}});assert.equal(body.parameters.size,'720*1280');});
test('母版登记和请求日志核查不触发供应商，且严格隔离账号',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'complete-receipt-'));try{let providerCalls=0;const provider={name:'wan',configured:true} as ReferenceProvider;
 const runtime=new ReferenceCloudService({dataDirectory:root,providers:[provider],mediaHost:{configured:true,put:(_owner,_scope,data)=>data,revoke:()=>{}},generateFrame:async()=>{providerCalls++;throw Error('fixture interrupted');}});
 await runtime.execute('owner',{op:'consent.set',scope:'portrait',granted:true,requestId:'consent',noticeVersion:'1',purpose:'fixture'});
 const reg=await runtime.execute('owner',{op:'frame.register',dataUrl:'data:image/png;base64,aW1hZ2U=',requestId:'frame'});assert.equal(reg.success,true);
 const receipt=await runtime.execute('owner',{op:'request.status',requestId:'frame'});assert.equal(receipt.success,true);if(receipt.success)assert.equal(receipt.data.requestState,'done');
 const other=await runtime.execute('other',{op:'request.status',requestId:'frame'});if(other.success)assert.equal(other.data.requestState,'missing');else assert.fail('read-only own receipt should not need consent');
 assert.equal(providerCalls,0);
 const frame={op:'shot.frame',imageDataUrls:['data:image/png;base64,aW1hZ2U='],prompt:'测试母版',requestId:'unknown',costConfirmed:true};
 await runtime.execute('owner',frame);assert.equal(providerCalls,1);
 const pending=await runtime.execute('owner',{op:'request.status',requestId:'unknown'});if(pending.success)assert.equal(pending.data.requestState,'pending');
 await runtime.execute('owner',frame);assert.equal(providerCalls,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
