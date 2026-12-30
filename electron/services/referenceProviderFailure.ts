import type { ReferenceProviderFailure } from '../../src/types/referenceProviderFailure';
export type { ReferenceProviderFailure } from '../../src/types/referenceProviderFailure';
const CODES = new Set(['InvalidParameter','InvalidParameter.Range','InvalidParameter.DataInspection','InvalidParameter.DataInspectionFailed','InvalidParameterValue','InvalidInput','InvalidApiKey','AccessDenied','Throttling','DataInspectionFailed','InternalError','ResourceNotFound','ModelNotFound','Model.AccessDenied','App.AccessDenied','Arrearage','isv.OUT_OF_SERVICE','BadRequest','UnsupportedOperation','Forbidden']);
const PARAMETERS = ['duration','ratio','resolution','reference_audio','reference_image','reference_video','media','model','prompt'] as const;
// 未识别业务码也可留作诊断，但只有固定白名单能用于确认拒绝；两种职责不能混为一谈。
function safeCode(value: unknown, redactValues: readonly string[] = []): string | undefined {
  const code=typeof value==='number' && Number.isSafeInteger(value)?String(value):typeof value==='string'?value:undefined;
  if(!code || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(code) || redactValues.some(secret=>secret && code.includes(secret)))return;
  if(!CODES.has(code) && /^(?:sk[-_]|secret(?:[-_.]|$)|bearer(?:[-_.]|$))|(?:^|[._-])(?:token|password)(?:$|[._-])/i.test(code))return;
  return code;
}
function safeMessage(value: unknown, redactValues: readonly string[] = []): string | undefined {
  if(typeof value!=='string')return;
  let message=value;
  // 先替换原请求中的密钥与文本，再截断；否则恰好跨越长度边界的秘密可能残留。
  for(const secret of [...redactValues].filter(Boolean).sort((a,b)=>b.length-a.length))message=message.split(secret).join('[已隐藏]');
  message=message.replace(/[\u0000-\u001f\u007f]/g,' ')
    .replace(/Bearer\s+[^\s,;]+/gi,'Bearer [已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g,'[已隐藏]')
    .replace(/((?:api[_ -]?key|access[_ -]?token|authorization|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[已隐藏]')
    .replace(/https?:\/\/[^\s"'<>]+/gi,'[地址已隐藏]')
    .replace(/data:[^,\s]+,[A-Za-z0-9+/_=-]+/gi,'[素材已隐藏]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s"'<>]+/g,'[路径已隐藏]')
    .replace(/\/(?:Users|home|private|tmp|var)\/[^\s"'<>]+/g,'[路径已隐藏]')
    .replace(/\b[A-Za-z0-9+/_-]{160,}={0,2}\b/g,'[长值已隐藏]')
    .replace(/\s+/g,' ').trim();
  return message?Array.from(message).slice(0,512).join(''):undefined;
}
export function safeProviderFailure(value: unknown): ReferenceProviderFailure | undefined {
  if (!value || typeof value !== 'object') return;
  const v=value as Record<string,unknown>;
  if(v.disposition!=='rejected' && v.disposition!=='unknown')return;
  const providerCode=safeCode(v.providerCode),providerMessage=safeMessage(v.providerMessage);
  return {disposition:v.disposition,
    ...(typeof v.httpStatus==='number' && Number.isInteger(v.httpStatus) && v.httpStatus>=100 && v.httpStatus<=599?{httpStatus:v.httpStatus}:{}),
    ...(providerCode?{providerCode}:{}),
    ...(providerMessage?{providerMessage}:{}),
    ...(typeof v.providerRequestId==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v.providerRequestId)?{providerRequestId:v.providerRequestId}:{}),
    ...(typeof v.parameter==='string' && PARAMETERS.includes(v.parameter as typeof PARAMETERS[number])?{parameter:v.parameter}:{})};
}
export function providerFailureFromResponse(status: number, value: unknown, trustedNative: boolean, context: {redactValues?:readonly string[];requestId?:string|null} = {}): ReferenceProviderFailure {
  const v=value && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:{};
  const error=v.error && typeof v.error==='object' && !Array.isArray(v.error)?v.error as Record<string,unknown>:{};
  const output=v.output && typeof v.output==='object'?v.output as Record<string,unknown>:{};
  const message=typeof v.message==='string'?v.message:error.message;
  const parameter=typeof message==='string'?PARAMETERS.find(key=>new RegExp('(?:^|[^a-z_])'+key+'(?:$|[^a-z_])','i').test(message)):undefined;
  const providerCode=[v.code,v.error_code,error.code].map(code=>safeCode(code,context.redactValues)).find(Boolean);
  const details=safeProviderFailure({disposition:'unknown',httpStatus:status,providerCode,providerMessage:safeMessage(message,context.redactValues),providerRequestId:v.request_id||error.request_id||context.requestId,parameter})!;
  // 保留未知业务码不等于确认请求未执行，更不代表未计费；绝不据此自动重发。
  if(trustedNative && status>=400 && status<500 && ![408,409,425,429].includes(status) && details.providerCode && CODES.has(details.providerCode) && details.providerRequestId && !output.task_id && !v.task_id && !error.task_id)details.disposition='rejected';
  return details;
}
export function providerFailureMessage(details: ReferenceProviderFailure): string {
  const fields=[details.httpStatus?'HTTP '+details.httpStatus:'',details.providerCode||'',details.parameter?'错误文本提及 '+details.parameter:'',details.providerRequestId?'供应商请求编号 '+details.providerRequestId:'',details.providerMessage?'供应商说明 '+details.providerMessage:''].filter(Boolean);
  return (details.disposition==='rejected'?'供应商明确拒绝本次请求':'供应商操作结果未确认')+(fields.length?'（'+fields.join('，')+'）':'')+'；不会自动重发。请核对供应商任务与计费后再选择恢复。';
}
