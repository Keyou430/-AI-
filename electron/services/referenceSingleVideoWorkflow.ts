import type { CompleteAsset, CompleteBindings, CompleteWork, PreparedCompletePlan } from './referenceCompleteWorkflow';
import { paid, startCompleteWork, validateCompleteSettings } from './referenceCompleteWorkflow';
import { buildNativeSubtitlePrompt } from './referenceNativeSubtitles';
import { estimateReferenceNarrationTiming } from '../shared/referenceNarrationTiming';
import { safeProviderFailure, providerFailureMessage } from './referenceProviderFailure';

type RecordValue = Record<string, unknown>;
export interface SingleVideoDependencies {
  save(): Promise<void>; assertCurrent(): Promise<void>; checkInputs(): Promise<void>; beforePaid?(): Promise<void>;
  cloud(request: RecordValue): Promise<RecordValue>;
  readAsset(asset: CompleteAsset): Promise<string>;
  materialize(assetId: string, kind: 'video'): Promise<{path: string; assetId: string}>;
  finalize(rawVideoPath: string): Promise<{outputPath: string; warning?: string}>;
}
function problem(code: string, message: string): never { throw Object.assign(new Error(message), {code}); }
function required(value: unknown, label: string): string {
  if(typeof value !== 'string' || !value) problem('INVALID_MODEL_RESPONSE', label+'未返回有效编号');
  return value;
}
export function createSingleVideoPlan(input: {
  id: string; sourceShots: Array<{text: string; scene?: string; title?: string}>; settings: unknown;
  bindings: CompleteBindings; portraits: CompleteAsset[]; backgrounds: CompleteAsset[];
  referenceVideos: CompleteAsset[]; referenceAudio: CompleteAsset; storyboardPrompt?: string;
}): PreparedCompletePlan {
  if(input.bindings.videoProtocol !== 'dashscope-happywan') problem('SINGLE_VIDEO_PROTOCOL_REQUIRED', '整片原生口播仅支持HappyWan，不会自动改用其他模型或拆段');
  if(!input.portraits.length || !input.referenceAudio) problem('REFERENCE_REQUIRED', '请选择本人参考图与本地参考声音');
  const settings = validateCompleteSettings(input.settings);
  const value = input.settings && typeof input.settings === 'object' ? input.settings as RecordValue : {};
  const speechRate = value.speechRate === undefined ? 'normal' : value.speechRate;
  if(speechRate !== 'slow' && speechRate !== 'normal' && speechRate !== 'fast') problem('INVALID_SPEECH_RATE', '口播语速仅支持较慢、标准或较快；不是精确倍速');
  settings.speechRate = speechRate;
  // 语速只作为表演指令：不修改台词/字幕，不向供应商发送未公开的speed参数。
  const speechRatePrompt = {
    slow:'语速较慢，吐字清晰，句间适度停顿，保持自然连贯，不故意拖长无意义停顿。',
    normal:'语速适中，自然清晰，按标点正常停顿。',
    fast:'语速较快，表达紧凑，减少多余停顿，但吐字清晰，不吞字、不省略台词。',
  }[speechRate];
  const requestedDuration = value.durationSec === undefined ? -1 : value.durationSec;
  if(typeof requestedDuration !== 'number' || !Number.isInteger(requestedDuration) || requestedDuration !== -1 && (requestedDuration < 2 || requestedDuration > 45)) problem('INVALID_SINGLE_DURATION', '整片时长须按台词估算或手动指定2～45秒整数');
  const durationMode = value.durationMode === undefined ? (requestedDuration===-1?'narration':'manual') : value.durationMode;
  if(durationMode!=='narration' && durationMode!=='manual') problem('INVALID_DURATION_MODE','时长模式须为按台词估算或手动时长');
  if(durationMode==='manual' && requestedDuration===-1) problem('INVALID_SINGLE_DURATION','手动时长须为2～45秒整数');
  // 只合并台词正文，不重写知识库卖点；环境音、标题与运镜不是要朗读的内容。
  const dialogue = input.sourceShots.map(s => typeof s.text === 'string' ? s.text.trim().replace(/^口播[：:]\s*/, '').trim() : '')
    .filter(text => text && !text.startsWith('仅环境音'));
  if(!dialogue.length) problem('INVALID_NARRATION', '请填写完整口播台词');
  const narration = dialogue.join('\n');
  const nativeSubtitles = buildNativeSubtitlePrompt(narration, settings.subtitleKeywords);
  const narrationTiming = estimateReferenceNarrationTiming(narration,speechRate);
  if(!narrationTiming.speechUnits) problem('INVALID_NARRATION','台词须含有可朗读的文字或数字，不能只有标点');
  if(narrationTiming.recommendedDurationSec>45) problem('NARRATION_DURATION_LIMIT','按当前台词与语速预估需要'+narrationTiming.recommendedDurationSec+'秒，超过单次45秒上限，请精简台词；不会截短预算、加速塞满或拆段');
  if(durationMode==='manual' && requestedDuration<narrationTiming.recommendedDurationSec) problem('NARRATION_DURATION_TOO_SHORT','当前台词建议至少'+narrationTiming.recommendedDurationSec+'秒，手动时长不足，请延长或按台词估算；未提交生成');
  settings.durationMode=durationMode;
  settings.durationSec=durationMode==='narration'?narrationTiming.recommendedDurationSec:requestedDuration;

  const prompt = [
    '一次生成一份连续完整的有声视频。以下仅为同一视频的完整口播台词，不生成分段视频。',
    '所有reference_image中的人物参考为同一位本人；保持人脸、发型、服装一致。背景参考仅用于场景，不引入其他人物。全片使用统一画幅与风格。',
    'reference_audio仅用于本人音色，不采用样音时长，不照搬样音原话或节奏；按下方新台词自然口播，保留本次模型生成的原生音轨。参考视频自带的声音不得当作台词。',
    '视频总时长：'+settings.durationSec+'秒。按完整台词和所选语速安排自然停顿，不为赶时长加速、吞字或省略台词；不依照参考声音的长度缩短本片。',
    '口播语速（仅表演指令，不朗读、不作为字幕）：'+speechRatePrompt,
    '完整台词（严格按顺序，不增删）：\n'+narration,
    `参考图顺序：前${input.portraits.length}张为本人，后${input.backgrounds.length}张仅为背景。`,
    nativeSubtitles.prompt,
  ].filter(Boolean).join('\n\n');
  if(prompt.length > 25000) problem('SINGLE_PROMPT_TOO_LONG', '完整台词与提示词合计超过25000字符，请缩短；不会自动拆段');
  return {id:input.id, mode:'single-pass', narrationTiming, nativeSubtitleVersion:1, nativeSubtitleKeywords:nativeSubtitles.keywords, settings, segmentCount:1, storyboardCount:dialogue.length, maxPaidOperations:1, frameMode:'original',
    warnings:['整片只提交一次视频生成，超时长不会拆段。','视频时长依据台词与所选语速估算，不使用样音长度；预计口播'+narrationTiming.estimatedSpeechSec+'秒、建议视频'+narrationTiming.recommendedDurationSec+'秒，仅估算，并非实测朗读时长。','语速仅为提示词引导，不是精确倍速；请试听核对，时长不足请增加时长或精简台词。','保留模型原生声音；原生字幕和重点样式是生成要求，模型不保证完整或准确，请核对。无真实时间戳不生成SRT；旧视频不会自动补字幕或重发。'],
    promptPreview:prompt, prompt, segments:[{text:narration}], voiceId:'', bindings:structuredClone(input.bindings),
    portraits:structuredClone(input.portraits), backgrounds:structuredClone(input.backgrounds), referenceVideos:structuredClone(input.referenceVideos), referenceAudio:structuredClone(input.referenceAudio)};
}
export function startSingleVideoWork(plan: PreparedCompletePlan, id: string): CompleteWork {
  if(plan.mode !== 'single-pass' || plan.segmentCount !== 1 || plan.maxPaidOperations !== 1) problem('INVALID_SINGLE_PLAN', '单次整片计划无效');
  return {...startCompleteWork(plan,id),mode:'single-pass'};
}
/** 原视频先独立落盘；每次仅推进一个检查点，未知收费结果永不换编号重发。 */
export async function advanceSingleVideoWork(work: CompleteWork, deps: SingleVideoDependencies): Promise<void> {
  if(work.status !== 'running') return;
  try {
    await deps.assertCurrent(); work.errorCode=undefined; work.providerFailure=undefined; work.message=undefined;
    const segment=work.segments[0];
    if(work.plan.mode !== 'single-pass' || work.segments.length !== 1) problem('INVALID_SINGLE_PLAN','整片工作项无效');
    if(work.stage === 'preflight') { await deps.checkInputs(); work.stage='visual'; }
    else if(work.stage === 'visual') {
      if(!work.frameAssetId) {
        const registered=await deps.cloud({op:'frame.register',dataUrl:await deps.readAsset(work.plan.portraits[0]),requestId:work.id+':frame-register'});
        work.frameAssetId=required(registered.assetId,'参考图'); await deps.save();
      }
      if(!work.referenceAudioAssetId) {
        const registered=await deps.cloud({op:'asset.register',dataUrl:await deps.readAsset(work.plan.referenceAudio!),requestId:work.id+':audio-register'});
        work.referenceAudioAssetId=required(registered.assetId,'参考声音');
      }
      work.stage='video';
    } else if(work.stage === 'video') {
      if(!segment.cloudShotId) {
        const response=await paid(work,deps,'video-1',work.requests['video-1']?{}:{op:'shot.submit',nativeAudio:true,profileId:work.plan.bindings.videoProfileId,
          frameAssetId:work.frameAssetId,audioAssetId:work.referenceAudioAssetId,prompt:work.plan.prompt,
          aspectRatio:work.settings.aspectRatio,resolution:work.settings.resolution,durationSec:work.settings.durationSec,riskConfirmed:true,
          referenceImageDataUrls:await Promise.all([...work.plan.portraits.slice(1),...work.plan.backgrounds].map(a=>deps.readAsset(a))),
          referenceVideoDataUrls:await Promise.all(work.plan.referenceVideos.map(a=>deps.readAsset(a)))});
        segment.cloudShotId=required(response.shotId,'整片任务');
      } else {
        const response=await deps.cloud({op:'shot.poll',shotId:segment.cloudShotId,requestId:work.id+':poll'});
        if(response.status === 'failed') problem('COMPLETE_VIDEO_FAILED','供应商确认整片视频生成失败；不会自动重发或拆段生成');
        if(response.status === 'succeeded') {segment.videoAssetId=required(response.assetId,'整片视频');work.stage='download';}
      }
    } else if(work.stage === 'download') {
      const material=await deps.materialize(required(segment.videoAssetId,'视频资产'),'video');
      work.rawVideoPath=material.path; segment.videoPath=material.path; work.stage='subtitles';
      // 与后处理分开保存，字幕/总状态失败不能剥夺用户保存已有视频的能力。
    } else if(work.stage === 'subtitles') {
      const result=await deps.finalize(required(work.rawVideoPath,'原视频'));
      work.outputPath=required(result.outputPath,'成片');work.message=result.warning;work.stage='complete';work.status='succeeded';work.resumable=false;
    }
    await deps.save();
  } catch(error) {
    const code=(error as {code?:string}).code;
    work.errorCode=typeof code==='string' && /^[A-Z_]{2,64}$/.test(code)?code:'COMPLETE_STEP_FAILED';
    work.providerFailure=safeProviderFailure((error as {providerFailure?:unknown}).providerFailure);
    work.message=work.providerFailure?providerFailureMessage(work.providerFailure):error instanceof Error?error.message.slice(0,400):'整片处理未完成';
    work.status=work.errorCode==='COMPLETE_VIDEO_FAILED'?'failed':'paused';work.resumable=work.status==='paused';await deps.save();
  }
}
