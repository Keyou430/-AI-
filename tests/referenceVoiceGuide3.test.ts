import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReferenceDesktopBridge, type ReferenceVideoRequest } from '../electron/services/referenceDesktopBridge';

const auditionText='周末的阳光洒进窗边，我准备了一份新的分享。接下来，请跟随我的声音，看看今天有哪些值得关注的内容。';
const wav='UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=';
const recordingAsset={id:'recording-1',name:'recording.wav',role:'recording' as const,type:'audio/wav',previewUrl:'data:audio/wav;base64,'+wav};
async function render(overrides:Record<string,unknown>={}) {
  const { ReferenceVoicePanel }=await import('../src/components/reference/ReferenceVoicePanel');
  return renderToStaticMarkup(React.createElement(ReferenceVoicePanel,{busy:false,recording:false,recordingMs:0,enrolled:false,canUseVoice:true,onRecord:()=>{},onEnroll:()=>{},onPreview:()=>{},...overrides}));
}
function button(html:string,label:string) {const item=html.split('</button>').map(value=>value.slice(value.lastIndexOf('<button'))).find(value=>value.startsWith('<button') && value.includes(label));assert.ok(item,'Missing button '+label);return item;}

test('录样默认跟读参考文案，同时保留自由录制入口且不当作授权声明',async()=>{
  const html=await render();assert.match(button(html,'跟读参考文案'),/aria-pressed="true"/);assert.match(button(html,'自由录制'),/aria-pressed="false"/);assert.ok(html.includes('大家好，今天我想和你分享一些实用的经验。'));const guide=html.split('data-recording-guide')[1]?.split('</div>')[0];assert.ok(guide);assert.doesNotMatch(guide,/同意|授权|肖像使用|音色使用/);assert.ok(guide.includes('参考朗读文案（不要求逐字匹配）'));
});

test('新录样必须先回听才能登记，没有录样或配置时登记不可用',async()=>{
  assert.match(button(await render(),'登记音色'),/ disabled=""/);const html=await render({recordingAsset});assert.match(html,/本人录样回听/);assert.match(button(html,'登记音色'),/ disabled=""/);assert.ok(html.includes('请先回听本次录样'));assert.match(button(await render({recordingAsset,canUseVoice:false}),'登记音色'),/ disabled=""/);
});

test('录音中不能切换录样模式或发起收费试听，但允许停止录音',async()=>{
  const html=await render({recording:true,enrolled:true});assert.match(button(html,'跟读参考文案'),/ disabled=""/);assert.match(button(html,'自由录制'),/ disabled=""/);assert.doesNotMatch(button(html,'停止录音'),/ disabled=""/);assert.match(button(html,'生成音色试听'),/ disabled=""/);
});

test('音色登记后提供不同的试听文案，可编辑但不锁定供应商',async()=>{
  const html=await render({enrolled:true});assert.ok(html.includes(auditionText));assert.match(html,/id="voice-audition-text"/);assert.match(html,/maxLength="200"/);assert.doesNotMatch(button(html,'生成音色试听'),/ disabled=""/);assert.ok(html.includes('以所选模型要求为准'));
});

test('生成的音色试听可回听，试听文本不匹配时不展示旧音频',async()=>{
  const previewUrl='data:audio/wav;base64,'+wav;const current=await render({enrolled:true,voicePreview:{text:auditionText,previewUrl}});assert.match(current,/复刻音色试听/);assert.ok(current.includes(previewUrl));const stale=await render({enrolled:true,voicePreview:{text:'旧试听文案',previewUrl}});assert.doesNotMatch(stale,/aria-label="复刻音色试听"/);
});

test('重新录制使用明确按钮，忙碌时不能重复登记或试听',async()=>{
  const html=await render({recordingAsset,enrolled:true,busy:true});assert.ok(html.includes('重新录音'));assert.match(button(html,'登记音色'),/ disabled=""/);assert.match(button(html,'生成音色试听'),/ disabled=""/);
});

test('换句试听沿用当前音色与费用确认，不把录样文案写入最终脚本',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'reference-voice-guide-'));const calls:Record<string,unknown>[]=[];const bridge=createReferenceDesktopBridge({root,listHistory:async()=>[],getHistory:async()=>undefined,exportVideo:async()=>{throw new Error('Unexpected export');},cloud:async(_owner,input)=>{calls.push(structuredClone(input));if(input.op==='consent.set')return{consent:{granted:input.granted}};if(input.op==='voice.enroll')return{voiceId:'custom-provider-voice'};if(input.op==='voice.preview')return{content:'data:audio/wav;base64,'+wav};throw new Error('Unexpected op '+input.op);}});
  const run=async(request:ReferenceVideoRequest)=>{const result=await bridge.run('owner',request);assert.equal(result.success,true,result.error);return result.data as any;};
  try {await run({op:'consent',kind:'likeness',granted:true});await run({op:'consent',kind:'voice',granted:true});const recorded=await run({op:'assets.record',mimeType:'audio/wav',data:wav});await run({op:'voice.enroll',assetId:recorded.asset.id,requestId:'voice-register',costConfirmed:true});const result=await run({op:'voice.preview',text:auditionText,requestId:'voice-audition',costConfirmed:true});assert.ok(result.asset.previewUrl.startsWith('data:audio/wav;base64,'));const request=calls.find(call=>call.op==='voice.preview')!;assert.equal(request.voiceId,'custom-provider-voice');assert.equal(request.text,auditionText);assert.equal(request.costConfirmed,true);const denied=await bridge.run('owner',{op:'voice.preview',text:auditionText,costConfirmed:false});assert.equal(denied.success,false);const project=await run({op:'project.create',source:'text',content:'用户最终准备的视频台词。'});assert.equal(project.project.shots[0].dialogue,'用户最终准备的视频台词。');}finally{await fs.rm(root,{recursive:true,force:true});}
});
