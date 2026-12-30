import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSingleVideoPlan } from '../electron/services/referenceSingleVideoWorkflow';
import { validateCompleteSettings } from '../electron/services/referenceCompleteWorkflow';
const asset={id:'reference',path:'D:/isolated/reference.wav',sha256:'a'.repeat(64),mimeType:'audio/wav'};
const nl=String.fromCharCode(10),dq=String.fromCharCode(34);
function plan(text='关键是有效转化。3天发布5条视频。',settings:Record<string,unknown>={}) {
 return createSingleVideoPlan({id:'native-test',sourceShots:[{text,scene:'同一人物自然口播'}],settings,bindings:{videoProtocol:'dashscope-happywan'},portraits:[{...asset,mimeType:'image/png'}],backgrounds:[],referenceVideos:[],referenceAudio:asset});
}
test('原生字幕逐句明确口播与双引号字幕，要求样式而非独立供应商参数',()=>{
 const p=plan('第一句话。第二句话！');assert.ok(p.prompt?.includes('第1句口播：'));assert.ok(p.prompt?.includes('「'));
 assert.ok(p.prompt?.includes('字幕：'+JSON.stringify('第一句话。')));assert.ok(p.prompt?.includes('字幕：'+JSON.stringify('第二句话！')));
 for(const word of ['白字黑描边','黄色加粗','安全区域','不超过两行','不遮挡人脸','水印'])assert.ok(p.prompt?.includes(word),word);
 assert.equal(p.segmentCount,1);assert.equal(p.maxPaidOperations,1);
});
test('自动重点只能来自台词，优先明确强调短语和数字单位',()=>{
 const p=plan();const words=(p as any).nativeSubtitleKeywords as string[];assert.ok(Array.isArray(words));
 assert.ok(words.includes('有效转化'));assert.ok(words.includes('3天'));assert.ok(words.includes('5条'));assert.ok(words.length<=12);assert.ok(words.every(w=>p.segments[0].text.includes(w)));
});
test('可选关键词规范化、去重、保存到冻结计划，不丢失用户选择',()=>{
 const keywords=[' 视频 ','有效转化','视频'];const p=plan(undefined,{subtitleKeywords:keywords});keywords.push('后改的词');
 assert.deepEqual((p.settings as any).subtitleKeywords,['视频','有效转化']);assert.deepEqual((p as any).nativeSubtitleKeywords.slice(0,2),['视频','有效转化']);assert.equal((p as any).nativeSubtitleVersion,1);
});
test('非法关键词和不在台词的重点词在规划前明确拒绝',()=>{
 for(const subtitleKeywords of ['错误格式',[3],[''],['字'.repeat(21)],['a'+nl+'b'],Array.from({length:13},(_,i)=>String(i))])assert.throws(()=>plan(undefined,{subtitleKeywords}),e=>(e as any).code==='INVALID_SUBTITLE_KEYWORDS');
 assert.throws(()=>plan(undefined,{subtitleKeywords:['不存在的关键词']}),e=>(e as any).code==='INVALID_SUBTITLE_KEYWORDS');
});
test('台词中的引号、角引号与换行保持为数据，字幕使用JSON字符串引用',()=>{
 const line='他说“重点”，又说'+dq+'收益'+dq+'与「真实」。';const p=plan(line+nl+'下一句。');
 assert.ok(p.prompt?.includes('字幕：'+JSON.stringify(line)));assert.ok(p.prompt?.includes('字幕：'+JSON.stringify('下一句。')));assert.ok(p.prompt?.includes(String.fromCharCode(92)+'u300c'));assert.equal(p.segments[0].text,line+nl+'下一句。');
});
test('设置规范化不影响旧整片默认值，也不把未知字段传给供应商',()=>{
 assert.deepEqual(validateCompleteSettings({}),{aspectRatio:'9:16',resolution:'720P',subtitles:true});assert.deepEqual((validateCompleteSettings({subtitleKeywords:[' 重点 ']}) as any).subtitleKeywords,['重点']);
});
test('原生字幕明确不保证效果、不伪造时间轴且长提示词仍受上限保护',()=>{
 const p=plan();assert.ok(p.warnings.some(w=>w.includes('不保证')));assert.ok(p.warnings.some(w=>w.includes('SRT')));assert.throws(()=>plan('长'.repeat(26000)),e=>(e as any).code==='SINGLE_PROMPT_TOO_LONG');
});
