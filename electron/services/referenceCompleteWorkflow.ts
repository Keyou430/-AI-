import type { ReferenceCompletePlan, ReferenceProjectSettings, ReferenceProjectTask } from '../../src/types/referenceProject';

import { getReferenceVideoCapabilities } from '../shared/referenceVideoCapabilities';
import type { ReferenceAspectRatio, ReferenceResolution } from '../../src/types/referenceProject';
import { validateNativeSubtitleKeywords } from './referenceNativeSubtitles';
import { safeProviderFailure, providerFailureMessage, type ReferenceProviderFailure } from './referenceProviderFailure';
type RecordValue = Record<string, unknown>;
export interface CompleteAsset { id: string; path: string; sha256: string; mimeType: string; }
export interface CompleteBindings { videoProtocol: string; videoProfileId?: string; frameProfileId?: string; videoModel?: string; }
export interface CompleteSegment { id: string; text: string; audioAssetId?: string; audioPath?: string; durationSec?: number; cloudShotId?: string; videoAssetId?: string; videoPath?: string; videoRequestKey?: string; }
export interface PreparedCompletePlan extends ReferenceCompletePlan {
  referenceAudio?: CompleteAsset; prompt?: string;
  segments: Array<{text: string}>; voiceId: string; bindings: CompleteBindings;
  portraits: CompleteAsset[]; backgrounds: CompleteAsset[]; referenceVideos: CompleteAsset[];
}
interface PaidCheckpoint { requestId: string; op: string; response?: RecordValue; failure?: ReferenceProviderFailure; }
export interface CompleteWork extends Omit<ReferenceProjectTask, 'totalSegments' | 'completedSegments' | 'currentSegment'> {
  plan: PreparedCompletePlan; segments: CompleteSegment[]; requests: Record<string, PaidCheckpoint>;
  frameAssetId?: string; generatedFrameAssetId?: string;
  recoveries?: Array<{sourceRequestId:string; action:'retry'|'attach'; originalResultUnknown?:boolean; at:string; newRequestId?:string; providerTaskId?:string}>;
  rawVideoPath?: string; referenceAudioAssetId?: string;
  outputPath?: string; subtitlePath?: string; sourceFingerprint?: string;
}
export interface CompleteCaption { text: string; startSec: number; endSec: number; }
export interface CompleteDependencies {
  save(): Promise<void>; assertCurrent(): Promise<void>; preflight(): Promise<void>; beforePaid?(): Promise<void>;
  cloud(request: RecordValue): Promise<RecordValue>;
  materialize(assetId: string, kind: 'audio' | 'frame' | 'video'): Promise<{path: string; assetId: string}>;
  measureAudio(filePath: string): Promise<number>;
  prepareMaster(work: CompleteWork, generatedAssetId?: string): Promise<string>;
  readImages?(work: CompleteWork): Promise<string[]>;
  readVideos?(work: CompleteWork): Promise<string[]>;
  render(segments: CompleteSegment[], captions: CompleteCaption[], settings: ReferenceProjectSettings): Promise<{outputPath: string; subtitlePath: string}>;
}

function problem(code: string, message: string): never { throw Object.assign(new Error(message), { code }); }
export function validateCompleteSettings(value: unknown, nativeModel?: string): ReferenceProjectSettings {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
  const aspectRatio = v.aspectRatio ?? '9:16', resolution = v.resolution ?? '720P';
  const native = nativeModel !== undefined;
  const capabilities = native ? getReferenceVideoCapabilities(nativeModel, String(resolution)) : { aspectRatios: ['9:16', '16:9'], resolutions: ['480P', '720P'] };
  if (!capabilities.aspectRatios.includes(aspectRatio as ReferenceAspectRatio) || !capabilities.resolutions.includes(resolution as ReferenceResolution)) problem('INVALID_PROJECT_SETTINGS', '当前模型不支持所选画幅或分辨率');
  if (v.subtitles !== undefined && typeof v.subtitles !== 'boolean') problem('INVALID_PROJECT_SETTINGS', '字幕开关必须为布尔值');
  if (!native && v.subtitles === false) problem('INVALID_PROJECT_SETTINGS', '旧版分段完整口播模式必须启用字幕');
  const subtitles = v.subtitles !== false;
  const subtitleKeywords = subtitles ? validateNativeSubtitleKeywords(v.subtitleKeywords) : undefined;
  return { aspectRatio: aspectRatio as ReferenceAspectRatio, resolution: resolution as ReferenceResolution, subtitles, ...(subtitleKeywords !== undefined ? { subtitleKeywords } : {}) };
}

/** 短句也是字幕单位。时间戳只由合成音频实测得到，绝不按字数推算。 */
export function splitReferenceNarration(value: string): string[] {
  if (typeof value !== 'string' || !value.trim() || value.length > 10000) problem('INVALID_NARRATION', '请提供1～10000字的完整口播文案');
  const sentences = value.trim().match(/[\s\S]*?[。！？!?；;\n]+|[\s\S]+$/gu) || [];
  const result: string[] = [];
  for (const sentence of sentences) {
    let chars = Array.from(sentence);
    while (chars.length > 36) {
      let boundary = 36;
      for (let i=35; i>=12; i--) if (/[，、,\s]/u.test(chars[i])) { boundary=i+1; break; }
      // 英文不能截在单词中间；过长不可分词在付费前明确拒绝。
      if (/[A-Za-z]/.test(chars[boundary-1]) && /[A-Za-z]/.test(chars[boundary])) {
        const space=chars.slice(0,boundary).map((c,i)=> /\s/.test(c)?i:-1).filter(i=>i>=0).pop();
        if (space === undefined) problem('NARRATION_TOKEN_TOO_LONG', '口播包含过长英文词或链接，请先断句');
        boundary=space+1;
      }
      result.push(chars.slice(0,boundary).join('')); chars=chars.slice(boundary);
    }
    if (chars.join('').trim()) result.push(chars.join(''));
  }
  if (!result.length) problem('INVALID_NARRATION', '口播文案没有可用内容');
  return result;
}

export function createCompletePlan(input: { id: string; sourceShots: Array<{text: string}>; settings: unknown; voiceId: string; bindings: CompleteBindings; portraits: CompleteAsset[]; backgrounds: CompleteAsset[]; referenceVideos: CompleteAsset[] }): PreparedCompletePlan {
  if (!input.voiceId || !input.portraits.length) problem('REFERENCE_REQUIRED', '请先登记可用音色并选择本人参考图');
  if (!['dashscope-happywan','dashscope-wan-s2v'].includes(input.bindings.videoProtocol)) problem('COMPLETE_PROTOCOL_UNSUPPORTED', '当前视频协议尚未完成整片参数适配，请明确选择已适配协议；不会自动切换供应商');
  if (input.referenceVideos.length && input.bindings.videoProtocol !== 'dashscope-happywan') problem('REFERENCE_VIDEO_UNSUPPORTED', '当前协议不支持参考视频，请移除或明确更换协议');
  const settings=validateCompleteSettings(input.settings);
  const segments=input.sourceShots.flatMap(s=>splitReferenceNarration(s.text).map(text=>({text})));
  if (!segments.length || segments.length>200) problem('COMPLETE_SEGMENT_LIMIT', '自动处理片段须为1～200段，请缩短文案');
  const frameMode=input.backgrounds.length ? 'generated' : 'original';
  return { id:input.id, settings, segmentCount:segments.length, maxPaidOperations:segments.length*2+(frameMode==='generated'?1:0), frameMode,
    warnings:['以实测语音时长生成句级字幕；输出1080画布不代表模型原生1080P。', ...(input.bindings.videoProtocol==='dashscope-happywan'?['HappyWan不是严格音频驱动对口型路线，不能保证口型和原音轨一致；成片使用确定的口播音轨。']:[])],
    segments, voiceId:input.voiceId, bindings:structuredClone(input.bindings), portraits:structuredClone(input.portraits), backgrounds:structuredClone(input.backgrounds), referenceVideos:structuredClone(input.referenceVideos) };
}
export function startCompleteWork(plan: PreparedCompletePlan, id: string): CompleteWork {
  return { id, status:'running', stage:'preflight', settings:structuredClone(plan.settings), paidOperations:0, maxPaidOperations:plan.maxPaidOperations, resumable:true,
    plan:structuredClone(plan), segments:plan.segments.map((s,i)=>({id:String(i+1),text:s.text})), requests:{} };
}
export function publicCompleteTask(work: CompleteWork): ReferenceProjectTask {
  const completedSegments=work.segments.filter(s=>s.videoPath).length;
  return {mode:work.plan.mode,rawVideoReady:Boolean(work.rawVideoPath),subtitleAvailable:Boolean(work.subtitlePath),id:work.id,status:work.status,stage:work.stage,settings:work.settings,totalSegments:work.segments.length,completedSegments,
    currentSegment:Math.min(work.segments.length, work.stage==='voice' ? work.segments.filter(s=>s.durationSec).length+1 : completedSegments+1),
    paidOperations:work.paidOperations,maxPaidOperations:work.maxPaidOperations,resumable:work.resumable,message:work.message,errorCode:work.errorCode,providerFailure:work.providerFailure,recovery:recoveryTarget(work) ? {segmentId:recoveryTarget(work)!.segment.id,sourceRequestId:recoveryTarget(work)!.checkpoint.requestId,canAttach:!recoveryTarget(work)!.segment.cloudShotId && recoveryTarget(work)!.checkpoint.failure?.disposition!=='rejected',nextMaxPaidOperations:work.maxPaidOperations+1} : undefined};
}
function required(value: unknown, label: string): string { if(typeof value!=='string'||!value)problem('INVALID_MODEL_RESPONSE',label+'未返回有效编号'); return value; }
function checkpointResponse(data: RecordValue): RecordValue {
  // 只保存可恢复的资产/任务编号，不把大段音频或签名URL复制进项目日志。
  const result: RecordValue={}; for(const key of ['assetId','shotId','status'])if(typeof data[key]==='string')result[key]=data[key]; return result;
}
export async function paid(work: CompleteWork, deps: Pick<CompleteDependencies, 'assertCurrent' | 'save' | 'cloud' | 'beforePaid'>, key: string, request: RecordValue): Promise<RecordValue> {
  await deps.assertCurrent();
  let checkpoint=work.requests[key];
  if (checkpoint?.response) return checkpoint.response;
  if (checkpoint) {
    const lookup=await deps.cloud({op:'request.status',requestId:checkpoint.requestId});
    const response=lookup.response as {success?:boolean;data?:RecordValue}|undefined;
    if(lookup.requestState==='done' && response?.success===false){checkpoint.failure=safeProviderFailure(((response as RecordValue).error as RecordValue)?.providerFailure);await deps.save();throwReceiptFailure((response as RecordValue).error);}
    if (lookup.requestState!=='done'||response?.success!==true||!response.data) {
      // pending 仍只核查原请求；保留已落盘的安全诊断，不能因刷新抹掉 HTTP 错误详情。
      const details=safeProviderFailure(checkpoint.failure);
      if(details)throw Object.assign(new Error(providerFailureMessage(details)),{code:'SUBMISSION_UNKNOWN',providerFailure:details});
      problem('SUBMISSION_UNKNOWN','该收费操作结果未确认；只核查原请求，不会自动重发，请先核对供应商任务。');
    }
    checkpoint.response=checkpointResponse(response.data); await deps.save(); return checkpoint.response;
  }
  await deps.beforePaid?.();
  if(work.paidOperations>=work.maxPaidOperations)problem('PROJECT_BUDGET_EXHAUSTED','已达到本项目授权调用次数，不再提交收费请求');
  checkpoint={requestId:work.id+':'+key,op:String(request.op)}; work.requests[key]=checkpoint; work.paidOperations++;
  // 先落盘再请求；任何中断都只能查原日志，不能通过更换requestId自动补发。
  await deps.save();
  try {
    const response=await deps.cloud({...request,requestId:checkpoint.requestId,costConfirmed:true});
    checkpoint.response=checkpointResponse(response); await deps.save(); return checkpoint.response;
  } catch(error) {
    checkpoint.failure=safeProviderFailure((error as {providerFailure?:unknown})?.providerFailure);
    await deps.save(); throw error;
  }
}
function throwReceiptFailure(value: unknown): never {
  const failure=value && typeof value==='object'?value as RecordValue:{};
  const details=safeProviderFailure(failure.providerFailure);
  throw Object.assign(new Error(details?providerFailureMessage(details):'供应商已有失败回执；请核对后单独授权补做，不会自动重发'),{code:details?.disposition==='rejected'?'PROVIDER_REJECTED':'PROVIDER_ERROR',providerFailure:details});
}
function recoveryTarget(work: CompleteWork) {
  if(work.plan.mode==='single-pass' || work.stage!=='video' || !['paused','failed'].includes(work.status))return;
  const segment=work.segments.find(s=>!s.videoPath);
  if(!segment || segment.videoAssetId || segment.cloudShotId && work.status!=='failed')return;
  const checkpoint=work.requests[segment.videoRequestKey||'video-'+segment.id];
  if(checkpoint)return {segment,checkpoint};
}
async function videoSubmission(work: CompleteWork,deps:CompleteDependencies,segment:CompleteSegment):Promise<RecordValue> {
  const references=work.plan.referenceVideos.length ? await deps.readVideos?.(work) : undefined;
  return {op:'shot.submit',profileId:work.plan.bindings.videoProfileId,frameAssetId:work.frameAssetId,audioAssetId:segment.audioAssetId,
    resolution:work.settings.resolution,aspectRatio:work.settings.aspectRatio,durationSec:segment.durationSec,riskConfirmed:true,
    prompt:'以唯一参考图保持同一人物、人脸、发型、服饰、背景与构图，固定机位，动作自然克制。人物口播台词：'+segment.text,
    ...(references?.length?{referenceVideoDataUrls:references}:{})};
}
/** 仅人工核验当前失败段；旧检查点不删除，新增一次授权不等于自动重试。 */
export async function recoverCompleteVideo(work:CompleteWork,deps:CompleteDependencies,input:RecordValue):Promise<void> {
  await deps.assertCurrent();
  const target=recoveryTarget(work);
  if(!target || input.taskId!==work.id || input.sourceRequestId!==target.checkpoint.requestId)problem('RECOVERY_TARGET_CHANGED','待恢复片段或任务已改变，请刷新；未新增收费提交');
  const {segment,checkpoint}=target;
  if(input.action!=='retry' && input.action!=='attach')problem('INVALID_REQUEST','恢复方式无效');
  if(input.action==='retry' && ((input.noResultConfirmed!==true && input.duplicateRiskConfirmed!==true) || input.costConfirmed!==true || input.maxPaidOperations!==work.maxPaidOperations+1))problem('RECOVERY_CONFIRMATION_REQUIRED','请确认原请求无有效结果，或明确承担原结果未知时重复生成与计费的风险，再授权仅补当前段1次及新的总上限');
  if(input.action==='attach' && (input.taskVerified!==true || typeof input.providerTaskId!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.providerTaskId)))problem('RECOVERY_CONFIRMATION_REQUIRED','请核对原任务属于当前片段、模型和输入一致，并填写有效供应商任务编号');
  await deps.beforePaid?.();
  const lookup=await deps.cloud({op:'request.status',requestId:checkpoint.requestId});
  const receipt=lookup.response as {success?:boolean;data?:RecordValue}|undefined;
  if(receipt?.success===true && receipt.data?.shotId){
    const shotId=required(receipt.data.shotId,'原视频任务');
    if(!segment.cloudShotId){checkpoint.response=checkpointResponse(receipt.data);segment.cloudShotId=shotId;work.status='running';work.resumable=true;work.errorCode=undefined;work.message='已核查到原成功回执，直接接续原任务，未新增收费授权。';await deps.save();return;}
    if(segment.cloudShotId!==shotId)problem('RECOVERY_TARGET_CHANGED','原视频任务不一致，请刷新');
    const status=await deps.cloud({op:'shot.poll',shotId,requestId:work.id+':recovery-check-'+segment.id});
    if(status.status!=='failed')problem('RECOVERY_TASK_ACTIVE','原任务尚未确认失败，请按原授权核查并继续；未新增收费授权');
  } else if(segment.cloudShotId)problem('RECOVERY_SOURCE_MISSING','无法核实原视频任务，不允许补做');
  if(input.action==='attach'){
    if(segment.cloudShotId)problem('RECOVERY_TASK_BOUND','当前段已有供应商任务，不能另行接回');
    const response=await deps.cloud({op:'shot.recover',sourceRequestId:checkpoint.requestId,submission:{...await videoSubmission(work,deps,segment),requestId:checkpoint.requestId,costConfirmed:true},providerTaskId:input.providerTaskId,taskVerified:true});
    const shotId=required(response.shotId,'核验后的视频任务');
    checkpoint.response=checkpointResponse(response);segment.cloudShotId=shotId;
    (work.recoveries||=[]).push({sourceRequestId:checkpoint.requestId,action:'attach',providerTaskId:String(input.providerTaskId),at:new Date().toISOString()});
    work.message='已用原配置核验并接回任务；未新增收费生成。';
  } else {
    const prefix='video-'+segment.id+'-retry-';
    const count=(work.recoveries||[]).filter(r=>r.newRequestId?.startsWith(work.id+':'+prefix)).length+1;
    const key=prefix+count;
    if(work.requests[key])problem('RECOVERY_TARGET_CHANGED','补做授权已使用，请刷新');
    (work.recoveries||=[]).push({sourceRequestId:checkpoint.requestId,action:'retry',newRequestId:work.id+':'+key,originalResultUnknown:input.noResultConfirmed!==true,at:new Date().toISOString()});
    segment.videoRequestKey=key;segment.cloudShotId=undefined;segment.videoAssetId=undefined;
    work.maxPaidOperations++;work.message='已单独授权仅补当前段1次，原请求历史和已完成片段保留。';
  }
  work.status='running';work.resumable=true;work.errorCode=undefined;work.providerFailure=undefined;await deps.save();
}
export function completeCaptions(segments: CompleteSegment[]): CompleteCaption[] {
  let elapsed=0; return segments.map(s=>{ if(!s.durationSec||!Number.isFinite(s.durationSec))problem('AUDIO_DURATION_REQUIRED','字幕缺少实际语音时长'); const startSec=elapsed; elapsed+=s.durationSec; return {text:s.text.trim(),startSec,endSec:elapsed}; });
}

/** 每次只推进一个可落盘步骤，主进程调度器负责继续，页面不承担执行职责。 */
export async function advanceCompleteWork(work: CompleteWork, deps: CompleteDependencies): Promise<void> {
  if(work.status!=='running')return;
  try {
    await deps.assertCurrent(); work.message=undefined; work.errorCode=undefined; work.providerFailure=undefined;
    if(work.stage==='preflight'){ await deps.preflight(); work.stage='voice'; }
    else if(work.stage==='voice'){
      const segment=work.segments.find(s=>!s.durationSec);
      if(!segment){work.stage='visual';}
      else {
        if(!segment.audioAssetId){const response=await paid(work,deps,'audio-'+segment.id,{op:'shot.audio',voiceId:work.plan.voiceId,text:segment.text});segment.audioAssetId=required(response.assetId,'语音');await deps.save();}
        if(!segment.audioPath){segment.audioPath=(await deps.materialize(segment.audioAssetId,'audio')).path;await deps.save();}
        const duration=await deps.measureAudio(segment.audioPath);
        const limit=work.plan.bindings.videoProtocol==='dashscope-wan-s2v'?20:45;
        if(!Number.isFinite(duration)||duration<=0||duration>=limit)problem('AUDIO_DURATION_LIMIT','实测单段口播时长超出当前模型限制，请调整文案后重新规划；未提交本段视频');
        segment.durationSec=duration;
      }
    } else if(work.stage==='visual'){
      if(work.plan.frameMode==='generated' && !work.generatedFrameAssetId){
        const response=await paid(work,deps,'master-frame',{op:'shot.frame',profileId:work.plan.bindings.frameProfileId,imageDataUrls:await deps.readImages?.(work) || [],
          prompt:'前面的人像参考均为同一位本人，后面仅为背景参考。请制作整片口播唯一人物母版，保持人脸身份、发型和服饰，固定中近景机位，完整保留头部，不添加字幕或文字。',
          aspectRatio:work.settings.aspectRatio});
        work.generatedFrameAssetId=required(response.assetId,'母版');await deps.save();
      }
      if(!work.frameAssetId){
        const imageDataUrl=await deps.prepareMaster(work,work.generatedFrameAssetId);
        const response=await deps.cloud({op:'frame.register',dataUrl:imageDataUrl,requestId:work.id+':frame-register'});
        work.frameAssetId=required(response.assetId,'母版登记');
      }
      work.stage='video';
    } else if(work.stage==='video'){
      const segment=work.segments.find(s=>!s.videoPath);
      if(!segment){work.stage='subtitles';}
      else if(!segment.cloudShotId){
        const response=await paid(work,deps,segment.videoRequestKey||'video-'+segment.id,await videoSubmission(work,deps,segment));
        segment.cloudShotId=required(response.shotId,'视频任务');
      } else {
        if(!segment.videoAssetId){
          const result=await deps.cloud({op:'shot.poll',shotId:segment.cloudShotId,requestId:work.id+':poll-'+segment.id});
          if(result.status==='failed')problem('COMPLETE_VIDEO_FAILED','供应商确认本段视频生成失败；不自动重新付费生成，请核对任务后另行授权。');
          if(result.status==='succeeded'){segment.videoAssetId=required(result.assetId,'视频');await deps.save();}
        }
        if(segment.videoAssetId)segment.videoPath=(await deps.materialize(segment.videoAssetId,'video')).path;
      }
    } else if(work.stage==='subtitles'){ completeCaptions(work.segments);work.stage='compose'; }
    else if(work.stage==='compose'){
      const output=await deps.render(work.segments,completeCaptions(work.segments),work.settings);
      work.outputPath=required(output.outputPath,'完整成片');work.subtitlePath=required(output.subtitlePath,'字幕文件');work.stage='complete';work.status='succeeded';work.resumable=false;
    }
    await deps.save();
  } catch(error){
    const code=(error as {code?:string}).code;
    work.errorCode=typeof code==='string' && /^[A-Z_]{2,64}$/.test(code)?code:'COMPLETE_STEP_FAILED';
    work.providerFailure=safeProviderFailure((error as {providerFailure?:unknown})?.providerFailure);
    work.message=work.providerFailure?providerFailureMessage(work.providerFailure):error instanceof Error?error.message.slice(0,400):'整片处理未完成，请核查当前步骤';
    work.status=work.errorCode==='COMPLETE_VIDEO_FAILED'?'failed':'paused';work.resumable=work.status==='paused';
    await deps.save();
  }
}
