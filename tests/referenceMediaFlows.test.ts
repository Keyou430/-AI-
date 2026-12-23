import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReferenceDesktopBridge } from '../electron/services/referenceDesktopBridge';
import { createReferenceProvider } from '../electron/services/referenceProviderAdapter';
import { RuntimeLogger } from '../electron/services/runtimeLogger';

const videoData = 'data:video/mp4;base64,' + Buffer.from('synthetic-reference-video').toString('base64');
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const profile = (protocol: 'dashscope-happywan' | 'dashscope-wan-s2v' = 'dashscope-happywan') => ({role:'video' as const, protocol, endpoint:'https://fixture.cn-beijing.maas.aliyuncs.com', model:'happywan-test', apiKey:'fixture-key'});

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-media-flows-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const calls: any[] = []; let picks = ['D:/synthetic/sample.mp4']; let durationMs = 10000; let supported = true;
  const bridge = createReferenceDesktopBridge({root, logger:new RuntimeLogger(path.join(root,'logs')), listHistory:async()=>[], getHistory:async()=>undefined, exportVideo:async()=>'',
    media: {
      choose: async () => picks,
      prepare: async (_source: string, destination: string, kind: string) => { await fs.writeFile(destination, 'synthetic-local-media'); return {type:_source.endsWith('.wav') ? 'audio/wav' : 'video/mp4',durationMs,size:21,hasAudio:true}; },
      extractVoice: async (_source: string, destination: string) => { await fs.writeFile(destination, 'RIFF-synthetic-voice'); return {type:'audio/wav',durationMs:10000,size:20,hasAudio:true}; },
    },
    cloud: async (_owner: string, request: any) => {calls.push(request); if(request.op === 'capabilities')return {referenceVideoSupported:supported,providers:{cosyvoice:true,wan:true},mediaHost:true,frameGeneration:true}; if(request.op==='consent.get')return {}; if(request.op==='consent.set')return {consent:{granted:request.granted===true}}; if(request.op==='voice.enroll')return {voiceId:'fixture-voice',status:'ready'}; if(request.op==='shot.audio')return {assetId:'audio-1',content:'data:audio/wav;base64,UklGRg=='};if(request.op==='shot.frame')return {assetId:'frame-1',content:'data:image/png;base64,aW1hZ2U='};if(request.op==='shot.submit')return {shotId:'job-1'};throw Error('unexpected cloud operation');},
  } as any);
  const run = (op: string, input: any = {}, owner = 'alice') => bridge.run(owner,{op,...input} as any);
  return {root, calls, run, setPicks:(next:string[])=>{picks=next;}, setSupported:(value:boolean)=>{supported=value;}, setDuration:(next:number)=>{durationMs=next;}};
}

test('导入声音源只在本地执行，不自动登记、不调用供应商', async t => {
  const f=await fixture(t); const result=await f.run('assets.media.import',{kind:'voiceSource'});
  assert.equal(result.success,true,JSON.stringify(result)); const state:any=(await f.run('state')).data;
  assert.equal(state.assets.filter((a:any)=>a.role==='voiceSource').length,1); assert.equal(state.assets.filter((a:any)=>a.role==='referenceVideo').length,0);
  assert.equal(f.calls.some(c=>c.op==='voice.enroll'),false);
});
test('取消原生文件选择不添加素材', async t => { const f=await fixture(t);f.setPicks([]); const r:any=await f.run('assets.media.import',{kind:'voiceSource'});assert.equal(r.success,true);assert.equal(r.data.canceled,true); });
test('参考视频使用独立角色，不能混入图片或录样',async t=>{ const f=await fixture(t);const r:any=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(r.success,true,JSON.stringify(r));assert.equal(r.data.assets[0].role,'referenceVideo');assert.equal(r.data.assets[0].durationMs,10000); });
test('参考视频最多10段，超过上限不会落盘入库',async t=>{const f=await fixture(t);f.setPicks(Array.from({length:11},(_,i)=>'D:/synthetic/'+i+'.mp4'));const r:any=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(r.success,false);assert.equal(r.errorCode,'REFERENCE_VIDEO_LIMIT');assert.equal(((await f.run('state')).data as any).assets.length,0);});
test('视频累计超过45秒整批回滚，不残留半次导入',async t=>{const f=await fixture(t);f.setPicks(['D:/a.mp4','D:/b.mp4']);f.setDuration(24000);const r:any=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(r.success,false);assert.equal(r.errorCode,'REFERENCE_VIDEO_LIMIT');assert.equal(((await f.run('state')).data as any).assets.length,0);});
test('声音源只能由所属账号提取，提取后录样统一WAV',async t=>{const f=await fixture(t);const imported:any=await f.run('assets.media.import',{kind:'voiceSource'});assert.equal(imported.success,true);const source=imported.data.assets.find((a:any)=>a.role==='voiceSource');const denied=await f.run('assets.voice.extract',{assetId:source.id,startMs:0,endMs:10000},'bob');assert.equal(denied.success,false);const extracted:any=await f.run('assets.voice.extract',{assetId:source.id,startMs:0,endMs:10000});assert.equal(extracted.success,true,JSON.stringify(extracted));assert.equal(extracted.data.asset.type,'audio/wav');assert.equal(extracted.data.asset.role,'recording');assert.equal(f.calls.length,0);});
test('非法裁剪范围在转换前拒绝',async t=>{const f=await fixture(t);const imported:any=await f.run('assets.media.import',{kind:'voiceSource'});assert.equal(imported.success,true);const id=imported.data.assets[0].id;for(const range of [[-1,10000],[0,0],[0,11000],[NaN,10000]]){const r:any=await f.run('assets.voice.extract',{assetId:id,startMs:range[0],endMs:range[1]});assert.equal(r.success,false);assert.equal(r.errorCode,'VOICE_RANGE_INVALID');}});
test('参考视频可独立移除，不误删人像与录样',async t=>{const f=await fixture(t);const r:any=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(r.success,true);const removed:any=await f.run('assets.remove',{assetId:r.data.assets[0].id});assert.equal(removed.success,true,JSON.stringify(removed));assert.equal(removed.data.assets.length,0);});
test('撤回声音同意会删除包含声音的voiceSource，但不会把参考视频当录样',async t=>{const f=await fixture(t);await f.run('assets.media.import',{kind:'voiceSource'});const r:any=await f.run('consent',{kind:'voice',granted:false});assert.equal(r.success,true);const state:any=(await f.run('state')).data;assert.ok(!state.assets.some((a:any)=>a.role==='voiceSource' && a.status!=='failed'));});

test('HappyWan先直传供应商临时OSS，再提交reference_video，不泄露Bearer',async()=>{
  const calls:any[]=[];const provider=createReferenceProvider(profile(),(async(input:any,init:any)=>{const url=String(input);calls.push({url,init});
    if(url.includes('/uploads?')){assert.equal(new URL(url).searchParams.get('model'),'happywan-test');return json({data:{upload_host:'https://dashscope-file-upload.oss-cn-beijing.aliyuncs.com',upload_dir:'temp/fixture',oss_access_key_id:'fixture-access',policy:'fixture-policy',signature:'fixture-signature',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true'}});}
    if(url.includes('.oss-cn-beijing.')){assert.equal(new Headers(init.headers).get('authorization'),null);assert.ok(init.body instanceof FormData);assert.equal(init.body.get('OSSAccessKeyId'),'fixture-access');assert.equal((init.body.get('file') as File).type,'video/mp4');return new Response('',{status:200});}
    const body=JSON.parse(init.body);assert.equal(new Headers(init.headers).get('X-DashScope-OssResourceResolve'),'enable');assert.equal(body.input.media.filter((x:any)=>x.type==='reference_video').length,1);assert.ok(body.input.media.at(-1).url.startsWith('oss://temp/fixture/'));return json({output:{task_id:'task-1'}});
  }) as typeof fetch);
  const result=await provider.submitShot({imageUrl:'data:image/png;base64,AAAA',audioUrl:'data:audio/wav;base64,AAAA',resolution:'480P',riskConfirmed:true,referenceVideoDataUrls:[videoData],prompt:'参考动作，不改变台词'} as any);assert.equal(result.taskId,'task-1');assert.equal(calls.length,3);
});
test('S2V不能静默忽略参考视频，必须在网络前明确拒绝',async()=>{let calls=0;const p=createReferenceProvider(profile('dashscope-wan-s2v'),(async()=>{calls++;return json({output:{task_id:'unexpected'}});}) as typeof fetch);await assert.rejects(p.submitShot({imageUrl:'a',audioUrl:'b',resolution:'480P',referenceVideoDataUrls:[videoData]} as any),(e:any)=>e.code==='REFERENCE_VIDEO_UNSUPPORTED');assert.equal(calls,0);});
test('未确认HappyWan风险时连临时素材都不能上传',async()=>{let calls=0;const p=createReferenceProvider(profile(),(async()=>{calls++;throw Error('unexpected');}) as typeof fetch);await assert.rejects(p.submitShot({imageUrl:'a',audioUrl:'b',resolution:'480P',referenceVideoDataUrls:[videoData]} as any));assert.equal(calls,0);});
test('OSS上传域名不合法时拒绝，不向任意第三方提交素材',async()=>{let calls=0;const p=createReferenceProvider(profile(),(async()=>{calls++;return json({data:{upload_host:'https://unrelated.example/upload',upload_dir:'temp',oss_access_key_id:'a',policy:'b',signature:'c',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true'}});}) as typeof fetch);await assert.rejects(p.submitShot({imageUrl:'a',audioUrl:'b',resolution:'480P',riskConfirmed:true,referenceVideoDataUrls:[videoData]} as any),/临时上传|upload/);assert.equal(calls,1);});

async function prepareShot(f: Awaited<ReturnType<typeof fixture>>) {
  const ok = async (op:string,input:any = {}) => {const r:any=await f.run(op,input);assert.equal(r.success,true,op+': '+JSON.stringify(r));return r.data;};
  for(const kind of ['likeness','voice'])await ok('consent',{kind,granted:true});
  const source=await ok('assets.media.import',{kind:'voiceSource'});
  const sample=await ok('assets.voice.extract',{assetId:source.assets.find((a:any)=>a.role==='voiceSource').id,startMs:0,endMs:10000});
  await ok('voice.enroll',{assetId:sample.asset.id,requestId:'voice',costConfirmed:true});
  await ok('assets.import',{files:[{name:'portrait.png',type:'image/png',data:'aW1hZ2U=',role:'portrait',isPrimary:true}]});
  const {project}=await ok('project.create',{source:'text',content:'仅使用用户确认的原始台词。'});
  const ids={projectId:project.id,shotId:project.shots[0].id};
  await ok('shot.audio',{...ids,requestId:'audio',costConfirmed:true});await ok('shot.frame',{...ids,requestId:'frame',costConfirmed:true});
  await ok('shot.confirm',{...ids,audioConfirmed:true,frameConfirmed:true});
  return ids;
}
test('仅导入并提取录样，不使用麦克风也能制备口播',async t=>{const f=await fixture(t);await prepareShot(f);assert.equal(f.calls.filter(c=>c.op==='shot.audio').length,1);});
test('未裁剪的声音源WAV不能绕过录样流程直接登记',async t=>{const f=await fixture(t);for(const kind of ['likeness','voice'])await f.run('consent',{kind,granted:true});f.setPicks(['D:/synthetic/source.wav']);const imported:any=await f.run('assets.media.import',{kind:'voiceSource'});assert.equal(imported.success,true);const result=await f.run('voice.enroll',{assetId:imported.data.assets[0].id,requestId:'wrong-source',costConfirmed:true});assert.equal(result.success,false);assert.equal(f.calls.filter(c=>c.op==='voice.enroll').length,0);});
test('提交只携带独立参考视频，不把声音源MP4作为视频参考；添加视频保留双确认',async t=>{const f=await fixture(t);const ids=await prepareShot(f);const imported:any=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(imported.success,true);assert.equal(imported.data.project.shots[0].audioConfirmed,true);assert.equal(imported.data.project.shots[0].frameConfirmed,true);const submitted:any=await f.run('shot.submit',{...ids,requestId:'submit',costConfirmed:true,riskConfirmed:true});assert.equal(submitted.success,true,JSON.stringify(submitted));const call=f.calls.find(c=>c.op==='shot.submit');assert.equal(call.referenceVideoDataUrls.length,1);assert.ok(call.prompt.includes('原始台词'));const refused=await f.run('assets.media.import',{kind:'referenceVideo'});assert.equal(refused.success,false,'生成中不得更换参考视频');});
test('未适配协议在收费提交前阻止，不静默丢弃参考视频',async t=>{const f=await fixture(t);const ids=await prepareShot(f);await f.run('assets.media.import',{kind:'referenceVideo'});f.setSupported(false);const result:any=await f.run('shot.submit',{...ids,requestId:'submit',costConfirmed:true,riskConfirmed:true});assert.equal(result.success,false);assert.equal(result.errorCode,'REFERENCE_VIDEO_UNSUPPORTED');assert.equal(f.calls.filter(c=>c.op==='shot.submit').length,0);});
test('导入失败日志含动作和诊断编号，不含素材名、路径或Base64正文',async t=>{const f=await fixture(t);f.setPicks(['D:/private/local-sensitive.mp4','D:/private/local-sensitive-2.mp4']);f.setDuration(24000);await f.run('assets.media.import',{kind:'referenceVideo'});const logs=await fs.readdir(path.join(f.root,'logs'));const text=(await Promise.all(logs.map(file=>fs.readFile(path.join(f.root,'logs',file),'utf8')))).join('');assert.ok(text.includes('assets.media.import'));assert.ok(text.includes('operationId'));assert.ok(text.includes('REFERENCE_VIDEO_LIMIT'));assert.ok(!text.includes('local-sensitive'));assert.ok(!text.includes('D:/private'));assert.ok(!text.includes('base64'));const dirs=await fs.readdir(f.root,{withFileTypes:true});for(const dir of dirs.filter(d=>d.isDirectory() && d.name!=='logs'))assert.deepEqual(await fs.readdir(path.join(f.root,dir.name,'assets')),[]);});