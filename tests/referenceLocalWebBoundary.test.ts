import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGatewayServer } from '../web-live/gateway';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';

test('本机网页网关不将模型配置、脚本或素材转发给鉴权服务器', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'reference-local-web-'));
  const calls: Array<{ url: string; body?: string }> = [];
  const gateway = createGatewayServer({ staticRoot: directory, dataDirectory: path.join(directory,'runtime'), authOrigin: 'https://auth.example', port: 0, fetchImpl: async (input, init) => {
    const url = String(input); calls.push({ url, body: init?.body ? String(init.body) : undefined });
    const route = new URL(url).pathname;
    if (route === '/v1/me') return Response.json({success:true,user:{id:'fixture-owner',role:'member'}});
    if (route === '/v1/login') { const body = JSON.parse(String(init?.body)); assert.deepEqual(Object.keys(body).sort(), ['password','username']); return Response.json({success:true,token:'a'.repeat(64)}); }
    throw Error('Authentication server received a business request');
  }});
  try {
    await new Promise<void>(resolve => gateway.server.once('listening', resolve));
    const origin = 'http://127.0.0.1:' + gateway.address().port;
    const headers = { Authorization: 'Bearer ' + 'a'.repeat(64), 'Content-Type': 'application/json' };
    const profile = {role:'video' as const,protocol:'reference-v1' as const,endpoint:'https://selected.example',model:'custom-video',apiKey:'private-test-key'};
    const id = referenceProfileId(profile);
    const caps = await fetch(origin + '/api/reference-video',{method:'POST',headers,body:JSON.stringify({op:'capabilities',referenceRouting:{active:{voice:'',frame:'',video:id},profiles:{[id]:profile}},privateScript:'must-stay-local'})});
    assert.equal(caps.status,200);const body=await caps.json() as any;assert.equal(body.data.execution,'local');
    const history = await fetch(origin+'/live/history',{headers});assert.equal(history.status,200);assert.deepEqual((await history.json() as any).data.items,[]);
    const login = await fetch(origin+'/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'fixture',password:'test-password',privateScript:'never-forward'})});
    assert.equal(login.status,200);
    assert.ok(calls.every(call => ['/v1/login','/v1/me'].includes(new URL(call.url).pathname)));
    assert.ok(calls.every(call => !String(call.body).includes('private-test-key') && !String(call.body).includes('privateScript')));
  } finally { gateway.server.closeAllConnections(); await gateway.close(); await fs.rm(directory,{recursive:true,force:true}); }
});
