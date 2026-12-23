import { randomUUID } from 'node:crypto';

const MAX_BYTES = 200 * 1024 * 1024;
const OSS_HOST = /^dashscope-[a-z0-9-]+\.oss-(?:accelerate|cn-[a-z0-9-]+)\.aliyuncs\.com$/i;
function invalid(message: string): never { throw Object.assign(new Error(message),{code:'REFERENCE_VIDEO_UPLOAD_FAILED'}); }

export function validateReferenceVideoDataUrls(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10) invalid('参考视频数量或格式无效。');
  let total = 0;
  for (const item of value) {
    if (typeof item !== 'string' || item.length > Math.ceil(MAX_BYTES/3)*4+64 || !/^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(item)) invalid('参考视频必须是本机校验后的 MP4。');
    const raw = item.slice(item.indexOf(',')+1);
    if(raw.length%4 !== 0)invalid('参考视频编码无效。');
    total += Buffer.byteLength(raw,'base64');
    if(total > MAX_BYTES)invalid('参考视频合计不能超过 200 MB。');
  }
  return value as string[];
}

/** HappyWan 视频不支持 Base64 内联；只直传策略指定的阿里云私有临时存储。 */
export async function uploadReferenceVideos(
  value: unknown, getPolicy: () => Promise<Record<string,unknown>>, fetchImpl: typeof fetch,
): Promise<string[]> {
  const items = validateReferenceVideoDataUrls(value); if (!items.length) return [];
  const response = await getPolicy();
  const p = response.data as Record<string,unknown> | undefined;
  if (!p || typeof p !== 'object')invalid('供应商未返回有效临时上传策略。');
  let host: URL; try {host=new URL(String(p.upload_host));} catch {invalid('临时上传地址无效。');}
  if (host.protocol !== 'https:' || host.username || host.password || host.port || host.search || host.hash || host.pathname !== '/' || !OSS_HOST.test(host.hostname))invalid('临时上传地址不在供应商允许范围内。');
  for(const field of ['upload_dir','oss_access_key_id','policy','signature'])if(typeof p[field] !== 'string' || !p[field] || (p[field] as string).length > 20000)invalid('临时上传策略缺少必要字段。');
  const directory = String(p.upload_dir).replace(/\/$/,'');
  if (!/^[a-zA-Z0-9/_-]+$/.test(directory) || directory.startsWith('/') || p.x_oss_object_acl !== 'private' || String(p.x_oss_forbid_overwrite) !== 'true')invalid('临时上传策略必须使用私有且禁止覆盖的目录。');
  const locations: string[] = [];
  for (const item of items) {
    const key = directory+'/'+randomUUID()+'.mp4', form = new FormData();
    form.append('OSSAccessKeyId',String(p.oss_access_key_id));form.append('policy',String(p.policy));form.append('Signature',String(p.signature));form.append('key',key);form.append('x-oss-object-acl','private');form.append('x-oss-forbid-overwrite','true');form.append('success_action_status','200');
    const bytes = Buffer.from(item.slice(item.indexOf(',')+1),'base64');
    form.append('file',new Blob([new Uint8Array(bytes)],{type:'video/mp4'}),'reference.mp4');
    // 此请求绝不携带模型 Bearer Key；签名策略仅用于供应商指定的 OSS 表单。
    const result = await fetchImpl(host,{method:'POST',redirect:'error',body:form});
    await result.body?.cancel();
    if(!result.ok)invalid('参考视频临时上传失败（HTTP '+result.status+'），未提交视频生成；请检查网络或配额。');
    locations.push('oss://'+key);
  }
  return locations;
}