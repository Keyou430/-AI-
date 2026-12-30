import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitReferenceNarration, validateCompleteSettings, createCompletePlan, startCompleteWork, advanceCompleteWork, publicCompleteTask, type CompleteDependencies } from '../electron/services/referenceCompleteWorkflow';

const portrait = { id: 'portrait', path: 'portrait.png', sha256: 'a', mimeType: 'image/png' };
const makePlan = () => createCompletePlan({ id: 'plan', sourceShots: [{ text: '大家好。欢迎了解产品。' }], settings: {}, voiceId: 'voice', bindings: { videoProtocol: 'dashscope-wan-s2v', videoProfileId: 'video-profile' }, portraits: [portrait], backgrounds: [], referenceVideos: [] });

function fixture() {
  const work = startCompleteWork(makePlan(), 'task');
  const calls: Record<string, unknown>[] = [];
  const cached = new Map<string, Record<string, unknown>>();
  let saves = 0;
  const deps: CompleteDependencies = {
    save: async () => { saves++; }, assertCurrent: async () => {}, preflight: async () => {},
    prepareMaster: async () => 'master.png', measureAudio: async () => 2.5,
    materialize: async id => ({ path: id + '.bin', assetId: id }),
    render: async (_segments, _captions, _settings) => ({ outputPath: 'complete.mp4', subtitlePath: 'complete.srt' }),
    cloud: async request => {
      calls.push(structuredClone(request));
      if (request.op === 'request.status') { const response = cached.get(String(request.requestId)); return response ? { requestState: 'done', response: { success: true, data: response } } : { requestState: 'pending' }; }
      if (request.op === 'shot.poll') return { status: 'succeeded', assetId: 'video-' + request.shotId };
      if (request.op === 'frame.register') return { assetId: 'master-asset' };
      const response = request.op === 'shot.submit' ? { shotId: 'cloud-' + request.requestId } : { assetId: 'asset-' + request.requestId };
      cached.set(String(request.requestId), response); return response;
    },
  };
  const finish = async () => { for (let i = 0; i < 60 && work.status === 'running'; i++) await advanceCompleteWork(work, deps); };
  return { work, calls, cached, deps, finish, get saves() { return saves; } };
}

test('短句拆分保留原文字词并限制字幕长度', () => {
  const text = '这是第一句话。第二句需要完整保留，不能漏字！欢迎大家。';
  const parts = splitReferenceNarration(text);
  assert.equal(parts.join(''), text); assert.ok(parts.every(p => Array.from(p).length <= 36));
  assert.ok(splitReferenceNarration('长'.repeat(90)).every(p => p.length <= 36));
});
test('项目规格默认竖屏且拒绝非法比例、分辨率和关闭字幕', () => {
  assert.deepEqual(validateCompleteSettings({}), { aspectRatio: '9:16', resolution: '720P', subtitles: true });
  for (const x of [{aspectRatio:'auto'}, {resolution:'1080P'}, {subtitles:false}]) assert.throws(() => validateCompleteSettings(x));
});
test('计划不收费、保留一个母版并设置有限授权次数', () => {
  const plan = makePlan(); assert.equal(plan.frameMode, 'original');
  assert.equal(plan.maxPaidOperations, plan.segmentCount * 2);
  assert.throws(() => createCompletePlan({ ...plan, id:'bad', sourceShots:[{text:'a'}], portraits:[], backgrounds:[], referenceVideos:[] } as any));
});
test('从准备到唯一成片全自动完成，不需要逐镜确认', async () => {
  const f=fixture(); await f.finish();
  assert.equal(f.work.status,'succeeded'); assert.equal(f.work.outputPath,'complete.mp4');
  const submits=f.calls.filter(c=>c.op==='shot.submit'); assert.equal(submits.length,f.work.segments.length);
  assert.ok(submits.every(c=>c.frameAssetId==='master-asset' && c.profileId==='video-profile' && c.aspectRatio==='9:16'));
  assert.equal(f.calls.filter(c=>c.op==='frame.register').length,1);
  assert.equal(f.work.paidOperations,f.work.maxPaidOperations);
  const publicTask=publicCompleteTask(f.work); assert.equal(publicTask.completedSegments,publicTask.totalSegments);
  assert.equal(JSON.stringify(publicTask).includes('portrait.png'),false);
});
test('中断后的未知请求只读查询，不会自动重发收费POST', async () => {
  const f=fixture(); await advanceCompleteWork(f.work,f.deps);
  let attempts=0; const cloud=f.deps.cloud; f.deps.cloud=async request=>{ if(request.op==='shot.audio'){attempts++;throw Error('网络中断');}return cloud(request);};
  await advanceCompleteWork(f.work,f.deps); assert.equal(f.work.status,'paused');
  f.work.status='running'; await advanceCompleteWork(f.work,f.deps);
  assert.equal(attempts,1); assert.equal(f.work.status,'paused'); assert.ok(f.calls.some(c=>c.op==='request.status'));
});
test('本地响应丢失时从已完成日志恢复，不新增供应商请求', async () => {
  const f=fixture(); await advanceCompleteWork(f.work,f.deps);
  const cloud=f.deps.cloud; let once=true;
  f.deps.cloud=async request=>{const response=await cloud(request); if(request.op==='shot.audio' && once){once=false;throw Error('响应丢失');}return response;};
  await advanceCompleteWork(f.work,f.deps); assert.equal(f.work.status,'paused');
  f.work.status='running'; await f.finish(); assert.equal(f.work.status,'succeeded');
  assert.equal(f.calls.filter(c=>c.op==='shot.audio').length,f.work.segments.length);
});
test('超过音频模型时长在任何视频提交前停止', async () => {
  const f=fixture(); f.deps.measureAudio=async()=>20; await f.finish();
  assert.notEqual(f.work.status,'succeeded'); assert.equal(f.calls.some(c=>c.op==='shot.submit'),false);
});
test('字幕使用真实音频边界而非按字数猜测，渲染失败只重做本地步骤', async () => {
  const f=fixture(); let renderAttempts=0; let captions: Array<{text:string;startSec:number;endSec:number}>=[];
  f.deps.render=async(_segments,cues)=>{renderAttempts++;captions=cues; if(renderAttempts===1)throw Error('磁盘暂时不可用'); return {outputPath:'complete.mp4',subtitlePath:'complete.srt'};};
  await f.finish(); const paid=f.calls.filter(c=>c.op==='shot.submit'||c.op==='shot.audio').length;
  f.work.status='running'; await f.finish(); assert.equal(f.work.status,'succeeded');
  assert.equal(f.calls.filter(c=>c.op==='shot.submit'||c.op==='shot.audio').length,paid);
  assert.equal(captions[0].endSec,2.5); assert.equal(captions[1].startSec,2.5);
});
