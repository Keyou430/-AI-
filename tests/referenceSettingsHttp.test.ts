import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createAuthServer} from '../server/authServer';
import {RemoteAuthService} from '../electron/services/remoteAuthService';
import {createLocalReferenceRuntime} from '../electron/services/referenceLocalRuntime';
import {callConfiguredReference} from '../electron/services/referenceCloudClient';
import {referenceProfileId} from '../electron/services/referenceProviderRouting';
import type {ReferenceRouting,ReferenceRole,ResolvedReferenceModel} from '../electron/services/referenceProviderTypes';
test('原登录身份约束本地三类模型配置，鉴权服务器不接收视频业务与密钥',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'reference-settings-http-'));let server:Awaited<ReturnType<typeof createAuthServer>>|undefined;
 try{server=await createAuthServer({dataDirectory:directory,adminPassword:'Http-settings-test-12345'});await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
  const requests:string[]=[];server.on('request',req=>requests.push(req.url||''));
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port;const client=new RemoteAuthService(url,3000,true);const actor=await client.login(1,'admin','Http-settings-test-12345');
  const routing:ReferenceRouting={active:{voice:'',frame:'',video:''},profiles:{}};for(const role of ['voice','frame','video'] as ReferenceRole[]){const p:ResolvedReferenceModel={role,protocol:'reference-v1',endpoint:'https://compatible.example/proxy',model:role+'-not-a-bailian-model',apiKey:'http-test-private-secret'};const id=referenceProfileId(p);routing.active[role]=id;routing.profiles[id]=p;}
  const context=client.referenceContext(1,actor.id);const runtime=createLocalReferenceRuntime({dataDirectory:path.join(directory,'client-runtime'),ownerId:actor.id,forbiddenOrigins:[context.authority],assertCurrent:context.assertCurrent,signal:context.signal,fetch:async()=>{throw Error('Capability checks must not call models')}});
  const caps=await callConfiguredReference(runtime.call,{op:'capabilities'},routing);
  assert.equal(caps.routingVersion,1);assert.equal(caps.execution,'local');assert.equal((caps.models as any).video,'video-not-a-bailian-model');assert.equal((caps.providers as any).wan,true);assert.equal(JSON.stringify(caps).includes('http-test-private-secret'),false);
  await assert.rejects(callConfiguredReference(runtime.call,{op:'shot.submit',requestId:'missing-cost'},routing));
  assert.deepEqual(requests,['/v1/login']);
  await client.logout(1);await assert.rejects(callConfiguredReference(runtime.call,{op:'capabilities'},routing));
  assert.ok(requests.every(route=>route.startsWith('/v1/')));
 }finally{if(server)await new Promise<void>(resolve=>{server!.close(()=>resolve());server!.closeAllConnections()});await fs.rm(directory,{recursive:true,force:true});}
});
