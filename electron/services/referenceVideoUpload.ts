import { randomUUID } from 'node:crypto';
import { AuthError } from './authError';
import { REFERENCE_AUDIO_MAX_BYTES, REFERENCE_AUDIO_MIME_TYPES, REFERENCE_IMAGE_MAX_BYTES, REFERENCE_IMAGE_MAX_COUNT } from '../shared/referenceVideoCapabilities';

const MAX_BYTES = 200 * 1024 * 1024;
const NATIVE_INLINE_OSS_THRESHOLD_BYTES = 5 * 1024 * 1024;

const OSS_HOST = /^dashscope-[a-z0-9-]+\.oss-(?:accelerate|cn-[a-z0-9-]+)\.aliyuncs\.com$/i;
function invalid(message: string): never { throw new AuthError('REFERENCE_VIDEO_UPLOAD_FAILED', message); }

const S2V_MEDIA = {
  image: {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
  },
  audio: {
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
  },
} as const;
const S2V_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const S2V_AUDIO_MAX_BYTES = 15 * 1024 * 1024;

type InlineS2VAsset = { mime: keyof typeof S2V_MEDIA.image | keyof typeof S2V_MEDIA.audio; bytes: Buffer };

function s2vInvalid(message: string): never {
  throw new AuthError('INVALID_ASSET', message);
}

function s2vUploadFailed(message: string): never {
  throw new AuthError('REFERENCE_MEDIA_UPLOAD_FAILED', message);
}

function parseInlineS2VAsset(value: string, kind: 'image' | 'audio'): InlineS2VAsset | undefined {
  if (!value.startsWith('data:')) return undefined;
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  const mime = match?.[1]?.toLowerCase();
  const encoded = match?.[2] ?? '';
  const allowed = S2V_MEDIA[kind] as Record<string, string>;
  if (!match || !mime || !Object.prototype.hasOwnProperty.call(allowed, mime) || !encoded || encoded.length % 4 !== 0) s2vInvalid('S2V 素材格式或 Base64 编码无效。');
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.toString('base64') !== encoded) s2vInvalid('S2V 素材格式或 Base64 编码无效。');
  const maxBytes = kind === 'image' ? S2V_IMAGE_MAX_BYTES : S2V_AUDIO_MAX_BYTES;
  if (bytes.length > maxBytes) s2vInvalid('S2V 素材超过允许大小。');
  return { mime: mime as InlineS2VAsset['mime'], bytes };
}

function validateS2VUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { s2vInvalid('S2V 素材地址无效。'); }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.hash || !url.hostname) {
    s2vInvalid('S2V 素材地址必须是无认证信息的 HTTP/HTTPS 地址。');
  }
}

function validateS2VValue(value: unknown, kind: 'image' | 'audio'): void {
  if (typeof value !== 'string' || !value) s2vInvalid('S2V 素材地址不能为空。');
  if (parseInlineS2VAsset(value, kind)) return;
  if (value.startsWith('data:') || value.startsWith('oss:')) s2vInvalid('S2V 素材地址不受信任。');
  validateS2VUrl(value);
}

type OssUploadPolicy = { host: URL; values: Record<string, string>; directory: string };
type OssAsset = { bytes: Buffer; mime: string; extension: string; filename: string };
type OssErrorFactory = (message: string) => never;

function validateOssUploadPolicy(response: Record<string, unknown>, fail: OssErrorFactory, messages: {
  invalidPolicy: string;
  invalidHost: string;
  missingFields: string;
  unsafeOptions: string;
}): OssUploadPolicy {
  const policy = response.data as Record<string, unknown> | undefined;
  if (!policy || typeof policy !== 'object') fail(messages.invalidPolicy);
  let host: URL;
  try { host = new URL(String(policy.upload_host)); } catch { fail(messages.invalidHost); }
  if (host.protocol !== 'https:' || host.username || host.password || host.port || host.search || host.hash || host.pathname !== '/' || !OSS_HOST.test(host.hostname)) {
    fail(messages.invalidHost);
  }
  for (const field of ['upload_dir', 'oss_access_key_id', 'policy', 'signature']) {
    if (typeof policy[field] !== 'string' || !policy[field] || (policy[field] as string).length > 20000) fail(messages.missingFields);
  }
  const directory = String(policy.upload_dir).replace(/\/$/, '');
  if (!/^[a-zA-Z0-9/_-]+$/.test(directory) || directory.startsWith('/') || policy.x_oss_object_acl !== 'private' || String(policy.x_oss_forbid_overwrite) !== 'true') {
    fail(messages.unsafeOptions);
  }
  return { host, directory, values: { accessKeyId: String(policy.oss_access_key_id), policy: String(policy.policy), signature: String(policy.signature) } };
}

async function uploadPrivateOssAsset(asset: OssAsset, policy: OssUploadPolicy, fetchImpl: typeof fetch, onFetchError?: OssErrorFactory, onHttpError?: (status: number) => never): Promise<string> {
  const key = policy.directory + '/' + randomUUID() + '.' + asset.extension;
  const form = new FormData();
  form.append('OSSAccessKeyId', policy.values.accessKeyId);
  form.append('policy', policy.values.policy);
  form.append('Signature', policy.values.signature);
  form.append('key', key);
  form.append('x-oss-object-acl', 'private');
  form.append('x-oss-forbid-overwrite', 'true');
  form.append('success_action_status', '200');
  form.append('file', new Blob([new Uint8Array(asset.bytes)], { type: asset.mime }), asset.filename);
  let result: Response;
  try { result = await fetchImpl(policy.host, { method: 'POST', redirect: 'error', body: form }); }
  catch (error) { if (onFetchError) onFetchError('S2V 素材临时上传失败。'); throw error; }
  await result.body?.cancel();
  if (!result.ok) {
    if (onHttpError) onHttpError(result.status);
    throw Error('OSS upload failed with HTTP ' + result.status);
  }
  return 'oss://' + key;
}

function s2vOssPolicy(response: Record<string, unknown>): OssUploadPolicy {
  return validateOssUploadPolicy(response, s2vUploadFailed, {
    invalidPolicy: 'S2V 临时上传策略无效。',
    invalidHost: 'S2V 临时上传地址不在供应商允许范围内。',
    missingFields: 'S2V 临时上传策略缺少必要字段。',
    unsafeOptions: 'S2V 临时上传策略未启用私有且禁止覆盖的安全配置。',
  });
}

async function uploadInlineS2VAsset(asset: InlineS2VAsset, policy: OssUploadPolicy, fetchImpl: typeof fetch): Promise<string> {
  const extension = S2V_MEDIA.image[asset.mime as keyof typeof S2V_MEDIA.image] ?? S2V_MEDIA.audio[asset.mime as keyof typeof S2V_MEDIA.audio];
  return uploadPrivateOssAsset({ bytes: asset.bytes, mime: asset.mime, extension, filename: 'reference.' + extension }, policy, fetchImpl, s2vUploadFailed, () => s2vUploadFailed('S2V 素材临时上传失败。'));
}

export function validateReferenceS2VInputs(input: { imageUrl: string; audioUrl: string }): void {
  if (!input || typeof input !== 'object') s2vInvalid('S2V 输入无效。');
  validateS2VValue(input.imageUrl, 'image');
  validateS2VValue(input.audioUrl, 'audio');
}

export async function uploadReferenceS2VInputs(
  input: { imageUrl: string; audioUrl: string },
  getPolicy: () => Promise<Record<string, unknown>>,
  fetchImpl: typeof fetch,
): Promise<{ imageUrl: string; audioUrl: string; ossResourceResolve: boolean }> {
  validateReferenceS2VInputs(input);
  const image = parseInlineS2VAsset(input.imageUrl, 'image');
  const audio = parseInlineS2VAsset(input.audioUrl, 'audio');
  if (!image && !audio) return { imageUrl: input.imageUrl, audioUrl: input.audioUrl, ossResourceResolve: false };

  let policyResponse: Record<string, unknown>;
  try {
    policyResponse = await getPolicy();
  } catch {
    s2vUploadFailed('S2V 临时上传策略获取失败。');
  }
  const policy = s2vOssPolicy(policyResponse);
  // 两项必须按固定顺序串行上传，任一项失败都不会继续提交第二项或生成请求。
  const imageUrl = image ? await uploadInlineS2VAsset(image, policy, fetchImpl) : input.imageUrl;
  const audioUrl = audio ? await uploadInlineS2VAsset(audio, policy, fetchImpl) : input.audioUrl;
  return { imageUrl, audioUrl, ossResourceResolve: true };
}

type NativeMedia = { mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'audio/wav' | 'audio/x-wav' | 'audio/mpeg' | 'audio/mp3'; bytes: Buffer };

function parseNativeMedia(value: string, kind: 'image' | 'audio'): NativeMedia | undefined {
  if (!value.startsWith('data:')) return undefined;
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  const mime = match?.[1]?.toLowerCase();
  const allowed: readonly string[] = kind === 'image' ? ['image/png', 'image/jpeg', 'image/webp'] : REFERENCE_AUDIO_MIME_TYPES;
  const encoded = match?.[2] ?? '';
  if (!match || !mime || !allowed.includes(mime) || !encoded || encoded.length % 4 !== 0) invalid('原生参考素材格式或 Base64 无效。');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const expectedBytes = encoded.length * 3 / 4 - padding;
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length !== expectedBytes) invalid('原生参考素材格式或 Base64 无效。');
  const maxBytes = kind === 'image' ? REFERENCE_IMAGE_MAX_BYTES : REFERENCE_AUDIO_MAX_BYTES;
  if (bytes.length > maxBytes) invalid(kind === 'image' ? '单张原生参考图不能超过 30 MB。' : '原生参考音频不能超过 15 MB。');
  return { mime: mime as NativeMedia['mime'], bytes };
}

function validateNativeMediaUrl(value: string, kind: 'image' | 'audio'): NativeMedia | undefined {
  if (typeof value !== 'string' || !value) invalid('原生参考素材地址无效。');
  const inline = parseNativeMedia(value, kind);
  if (inline) return inline;
  if (value.startsWith('data:') || value.startsWith('oss:')) invalid('原生参考素材地址无效。');
  validateS2VUrl(value);
  return undefined;
}

export async function uploadNativeReferenceInputs(
  input: { imageUrl: string; audioUrl: string; referenceImageDataUrls?: string[] },
  getPolicy: () => Promise<Record<string, unknown>>,
  fetchImpl: typeof fetch,
): Promise<{ imageUrl: string; audioUrl: string; referenceImageUrls: string[]; ossResourceResolve: boolean }> {
  if (!input || typeof input !== 'object') invalid('原生参考素材输入无效。');
  const image = validateNativeMediaUrl(input.imageUrl, 'image');
  const audio = validateNativeMediaUrl(input.audioUrl, 'audio');
  const references = input.referenceImageDataUrls ?? [];
  if (!Array.isArray(references) || references.length + 1 > REFERENCE_IMAGE_MAX_COUNT) invalid('原生参考图总数不能超过 50 张。');
  const referenceAssets = references.map(value => {
    if (typeof value !== 'string') invalid('原生参考图地址无效。');
    return validateNativeMediaUrl(value, 'image');
  });
  const inlineAssets = [image, audio, ...referenceAssets];
  const inlineValues = [input.imageUrl, input.audioUrl, ...references];
  const inlineTextBytes = inlineAssets.reduce((total, asset, index) => total + (asset ? Buffer.byteLength(inlineValues[index], 'utf8') : 0), 0);
  const shouldUpload = inlineTextBytes > NATIVE_INLINE_OSS_THRESHOLD_BYTES;
  if (!shouldUpload) return { imageUrl: input.imageUrl, audioUrl: input.audioUrl, referenceImageUrls: references, ossResourceResolve: false };

  const response = await getPolicy();
  const policy = validateOssUploadPolicy(response, invalid, {
    invalidPolicy: '供应商未返回有效临时上传策略。',
    invalidHost: '临时上传地址不在供应商允许范围内。',
    missingFields: '临时上传策略缺少必要字段。',
    unsafeOptions: '临时上传策略必须为私有且禁止覆盖。',
  });
  const upload = async (asset: NativeMedia | undefined, fallback: string, filename: string): Promise<string> => {
    if (!asset) return fallback;
    const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3' } as const)[asset.mime];
    return uploadPrivateOssAsset({ bytes: asset.bytes, mime: asset.mime, extension, filename }, policy, fetchImpl, undefined,
      status => invalid('原生参考素材临时上传失败（HTTP ' + status + '）'));
  };
  const imageUrl = await upload(image, input.imageUrl, 'reference-image');
  const audioUrl = await upload(audio, input.audioUrl, 'reference-audio');
  const referenceImageUrls: string[] = [];
  for (let index = 0; index < references.length; index++) {
    referenceImageUrls.push(await upload(referenceAssets[index], references[index], 'reference-image'));
  }
  return { imageUrl, audioUrl, referenceImageUrls, ossResourceResolve: true };
}

export function validateReferenceVideoDataUrls(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10) invalid('参考视频数量或格式无效。');
  for (const item of value) {
    if (typeof item !== 'string' || item.length > Math.ceil(MAX_BYTES/3)*4+64 || !/^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(item)) invalid('参考视频必须是本机校验后的 MP4。');
    const raw = item.slice(item.indexOf(',')+1);
    if(raw.length%4 !== 0)invalid('参考视频编码无效。');
    if (Buffer.byteLength(raw, 'base64') > MAX_BYTES) invalid('单段参考视频不能超过 200 MB。');
  }
  return value as string[];
}

/** HappyWan 视频不支持 Base64 内联；只直传策略指定的阿里云私有临时存储。 */
export async function uploadReferenceVideos(
  value: unknown, getPolicy: () => Promise<Record<string,unknown>>, fetchImpl: typeof fetch,
): Promise<string[]> {
  const items = validateReferenceVideoDataUrls(value); if (!items.length) return [];
  const response = await getPolicy();
  const policy = validateOssUploadPolicy(response, invalid, {
    invalidPolicy: '供应商未返回有效临时上传策略。',
    invalidHost: '临时上传地址不在供应商允许范围内。',
    missingFields: '临时上传策略缺少必要字段。',
    unsafeOptions: '临时上传策略必须使用私有且禁止覆盖的目录。',
  });
  const locations: string[] = [];
  for (const item of items) {
    const bytes = Buffer.from(item.slice(item.indexOf(',') + 1), 'base64');
    // Do not simulate a Bearer key; signed fields are accepted only in the supplier OSS form.
    locations.push(await uploadPrivateOssAsset(
      { bytes, mime: 'video/mp4', extension: 'mp4', filename: 'reference.mp4' },
      policy,
      fetchImpl,
      undefined,
      status => invalid('参考视频临时上传失败（HTTP '+status+'），未提交视频生成；请检查网络或配额。'),
    ));
  }
  return locations;
}