import net from 'node:net';
import { AuthError } from './authError';
import { providerFailureFromResponse, providerFailureMessage, type ReferenceProviderFailure } from './referenceProviderFailure';
import { uploadNativeReferenceInputs, uploadReferenceS2VInputs, uploadReferenceVideos, validateReferenceVideoDataUrls } from './referenceVideoUpload';
import type { ReferenceProvider, ReferenceVoiceEnrollmentInput, ReferenceVoiceSynthesisResult } from './referenceModelRuntime';
import type { ReferenceProtocol, ResolvedReferenceModel } from './referenceProviderTypes';
import { getReferenceVideoCapabilities } from '../shared/referenceVideoCapabilities';

export type ReferenceProviderProfile = ResolvedReferenceModel;
export type ReferenceSubmitShotInput = { imageUrl: string; audioUrl: string; resolution: '480P' | '720P' | '1080P' | '4K'; aspectRatio?: 'adaptive' | '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | 'UHD' | 'DCI'; durationSec?: number; riskConfirmed?: boolean; nativeAudio?: boolean; referenceImageDataUrls?: string[]; referenceVideoDataUrls?: string[]; prompt?: string };
type FetchLike = typeof fetch;

const PROVIDER_RESPONSE_MESSAGES = {
  PROVIDER_HTTP_ERROR: '供应商接口返回了失败状态',
  PROVIDER_RESPONSE_NOT_JSON: '供应商未返回可解析的 JSON 数据',
  PROVIDER_RESPONSE_INVALID: '供应商返回的数据结构不符合接口协议',
  PROVIDER_BUSINESS_ERROR: '供应商返回了业务错误，未确认生成成功',
  PROVIDER_AUDIO_URL_MISSING: '供应商未返回可用的音频下载地址',
  PROVIDER_AUDIO_URL_INVALID: '供应商返回的音频地址格式无效',
  PROVIDER_AUDIO_URL_INSECURE: '供应商返回了非 HTTPS 音频地址，已阻止不安全下载',
  PROVIDER_AUDIO_HOST_REJECTED: '供应商返回的音频下载域名不在受信任列表，已阻止下载',
  PROVIDER_AUDIO_URL_UNSAFE: '供应商返回的音频地址含有不安全内容，已阻止下载',
  PROVIDER_AUDIO_STREAM_INCOMPLETE: '供应商音频流未完整结束，未保存残缺录音',
  PROVIDER_AUDIO_STREAM_INVALID: '供应商音频流内容无效，未保存不可播放的录音',
  PROVIDER_AUDIO_TOO_LARGE: '供应商返回的音频超过 50 MB 限制',
} as const;

// 只携带本地定义的错误分类，不能把上游正文、密钥或签名链接写进日志和界面。
export class ReferenceProviderResponseError extends Error {
  constructor(readonly code: keyof typeof PROVIDER_RESPONSE_MESSAGES, readonly status?: number, readonly providerFailure?: ReferenceProviderFailure) {
    super(providerFailure ? providerFailureMessage(providerFailure) : PROVIDER_RESPONSE_MESSAGES[code]);
  }
}

export interface AdaptedReferenceProvider extends ReferenceProvider {
  readonly profile: ReferenceProviderProfile;
  readonly profileId?: string;
  readonly protocol: ReferenceProtocol;
  readonly endpointOrigin: string;
  submitShot(input: ReferenceSubmitShotInput): Promise<{ taskId: string }>;
  queryVoiceDetails(providerId: string): Promise<{ status: 'OK' | 'DEPLOYING' | 'UNDEPLOYED'; targetModel: string }>;
  generateFrame?(input: { imageDataUrls: string[]; prompt: string; aspectRatio?: '9:16'|'16:9' }): Promise<string>;
}

const DASH_SCOPE_ASSET_HOST = /^(?:dashscope-[a-z0-9-]+\.oss-(?:accelerate|cn-[a-z0-9-]+)\.aliyuncs\.com|dashscope-result-[a-z0-9-]+\.oss-cn-[a-z0-9-]+\.aliyuncs\.com)$/i;

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map(Number);
  return parts.length === 4 && parts.every(Number.isInteger) && (
    parts[0] === 10 || parts[0] === 127 || (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) || parts[0] === 0
  );
}

export function isAllowedReferenceEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname) return false;
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname.endsWith('.lan')) return false;
    if (net.isIP(hostname) !== 0 && (isPrivateIpv4(hostname) || hostname === '::1' || hostname === '::')) return false;
    return true;
  } catch {
    return false;
  }
}

function endpointUrl(base: string, suffix: string): URL {
  if (!isAllowedReferenceEndpoint(base)) throw new Error('reference endpoint must be a public HTTPS URL');
  const root = new URL(base);
  const basePath = root.pathname.replace(/\/+$/, '');
  const suffixPath = suffix.startsWith('/') ? suffix : `/${suffix}`;
  const path = suffixPath.startsWith(basePath + '/') || suffixPath === basePath
    ? suffixPath
    : basePath + suffixPath;
  return new URL(root.origin + (path || '/'));
}

function approvedDashScopeAsset(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && DASH_SCOPE_ASSET_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`provider-missing-${field}`);
  return value.trim();
}

function voiceStatus(value: unknown, allowMissing = false): 'OK' | 'DEPLOYING' | 'UNDEPLOYED' {
  if (value === undefined && allowMissing) return 'DEPLOYING';
  const status = typeof value === 'string' ? value.toUpperCase() : '';
  if (status === 'OK' || status === 'READY') return 'OK';
  if (status === 'DEPLOYING' || status === 'PENDING') return 'DEPLOYING';
  if (status === 'UNDEPLOYED' || status === 'FAILED') return 'UNDEPLOYED';
  throw Object.assign(new Error('供应商返回未知音色状态，请检查适配协议'), { code: 'VOICE_STATUS_UNKNOWN' });
}

function outputOf(value: Record<string, unknown>): Record<string, unknown> {
  return value.output && typeof value.output === 'object' && !Array.isArray(value.output) ? value.output as Record<string, unknown> : {};
}

async function readProviderJson(response: Response, trustedNative = false, redactValues: readonly string[] = []): Promise<Record<string, unknown>> {
  const context={redactValues,requestId:response.headers.get('x-request-id')||response.headers.get('x-dashscope-request-id')};
  const value: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ReferenceProviderResponseError(response.ok ? 'PROVIDER_RESPONSE_NOT_JSON' : 'PROVIDER_HTTP_ERROR', response.status, response.ok?undefined:providerFailureFromResponse(response.status,{},trustedNative,context));
  });
  if (!response.ok) throw new ReferenceProviderResponseError('PROVIDER_HTTP_ERROR', response.status, providerFailureFromResponse(response.status, value, trustedNative,context));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReferenceProviderResponseError('PROVIDER_RESPONSE_INVALID', response.status);
  return value as Record<string, unknown>;
}

function voiceResultFromJson(response: Record<string, unknown>): ReferenceVoiceSynthesisResult {
  if (typeof response.code === 'string' && response.code.trim()) throw new ReferenceProviderResponseError('PROVIDER_BUSINESS_ERROR');
  const audio = outputOf(response).audio;
  const assetUrl = audio && typeof audio === 'object' ? (audio as Record<string, unknown>).url : undefined;
  if (typeof assetUrl !== 'string' || !assetUrl.trim()) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_URL_MISSING');
  if (!approvedDashScopeAsset(assetUrl)) {
    let url: URL;
    try { url = new URL(assetUrl); } catch { throw new ReferenceProviderResponseError('PROVIDER_AUDIO_URL_INVALID'); }
    if (url.protocol !== 'https:') throw new ReferenceProviderResponseError('PROVIDER_AUDIO_URL_INSECURE');
    if (url.username || url.password || url.hash) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_URL_UNSAFE');
    throw new ReferenceProviderResponseError('PROVIDER_AUDIO_HOST_REJECTED');
  }
  return { assetUrl };
}

async function readVoiceStream(response: Response): Promise<ReferenceVoiceSynthesisResult> {
  if (!response.body) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_STREAM_INCOMPLETE');
  const maxBytes = 50 * 1024 * 1024;
  // Base64 约增加三分之一体积；事件缓冲和累计音频同时设上限。
  const maxEventChars = Math.ceil(maxBytes / 3) * 4 + 64 * 1024;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: Buffer[] = [];
  let bytes = 0, pending = '', eventType = '', eventChars = 0;
  let dataLines: string[] = [];
  let complete = false, resultUrl: unknown;
  const dispatch = () => {
    const raw = dataLines.join(String.fromCharCode(10));
    const type = eventType;
    dataLines = []; eventType = ''; eventChars = 0;
    if (!raw || raw === '[DONE]') return;
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new ReferenceProviderResponseError('PROVIDER_RESPONSE_NOT_JSON', response.status); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReferenceProviderResponseError('PROVIDER_RESPONSE_INVALID', response.status);
    const record = value as Record<string, unknown>;
    if (type === 'error' || (typeof record.code === 'string' && record.code.trim())) throw new ReferenceProviderResponseError('PROVIDER_BUSINESS_ERROR');
    const output = outputOf(record);
    const audio = output.audio && typeof output.audio === 'object' ? output.audio as Record<string, unknown> : {};
    const encoded = audio.data;
    if (encoded !== undefined && typeof encoded !== 'string') throw new ReferenceProviderResponseError('PROVIDER_AUDIO_STREAM_INVALID');
    if (typeof encoded === 'string' && encoded) {
      if (encoded.length > Math.ceil(maxBytes / 3) * 4) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_TOO_LARGE');
      if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_STREAM_INVALID');
      const chunk = Buffer.from(encoded, 'base64'); bytes += chunk.length;
      if (bytes > maxBytes) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_TOO_LARGE');
      chunks.push(chunk);
    }
    if (output.finish_reason === 'stop') { complete = true; resultUrl = audio.url; }
  };
  const receiveLine = (line: string) => {
    if (!line) { dispatch(); return; }
    if (line.startsWith(':')) return;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
    if (field === 'event') eventType = value;
    if (field === 'data') {
      eventChars += value.length;
      if (eventChars > maxEventChars) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_TOO_LARGE');
      dataLines.push(value);
    }
  };
  // SSE 事件和 UTF-8 字符都可能跨网络包；只有明确 stop 后才采用完整音频。
  const consume = (text: string, eof = false) => {
    pending += text;
    while (!complete) {
      const cr = pending.indexOf(String.fromCharCode(13)), lf = pending.indexOf(String.fromCharCode(10));
      const end = cr < 0 ? lf : lf < 0 ? cr : Math.min(cr, lf);
      if (end < 0 || (!eof && end === pending.length - 1 && pending.charCodeAt(end) === 13)) break;
      const line = pending.slice(0, end);
      const width = pending.charCodeAt(end) === 13 && pending.charCodeAt(end + 1) === 10 ? 2 : 1;
      pending = pending.slice(end + width); receiveLine(line);
    }
    if (pending.length + eventChars > maxEventChars) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_TOO_LARGE');
    if (eof && !complete) { if (pending) { receiveLine(pending); pending = ''; } dispatch(); }
  };
  try {
    while (!complete) {
      const next = await reader.read();
      if (next.done) { consume(decoder.decode(), true); break; }
      consume(decoder.decode(next.value, { stream: true }));
    }
    if (!complete) throw new ReferenceProviderResponseError('PROVIDER_AUDIO_STREAM_INCOMPLETE');
    if (!bytes) return voiceResultFromJson({ output: { audio: { url: resultUrl } } });
    const audio = Buffer.concat(chunks, bytes);
    if (audio.length < 44 || audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') throw new ReferenceProviderResponseError('PROVIDER_AUDIO_STREAM_INVALID');
    return { audioDataUrl: 'data:audio/wav;base64,' + audio.toString('base64') };
  } finally {
    // 清理流不能覆盖原始结果，更不能因此重发已经提交的收费请求。
    await reader.cancel().catch(() => undefined);
  }
}

export async function synthesizeDashScopeVoice(endpoint: string, apiKey: string, input: { model: string; providerId: string; text: string }, fetchImpl: FetchLike = fetch): Promise<ReferenceVoiceSynthesisResult> {
  const response = await fetchImpl(endpointUrl(endpoint, '/api/v1/services/audio/tts/SpeechSynthesizer'), {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-DashScope-SSE': 'enable' },
    body: JSON.stringify({ model: input.model, input: { text: input.text, voice: input.providerId, format: 'wav', sample_rate: 24000 } }),
  });
  if (!response.ok || (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase() !== 'text/event-stream') return voiceResultFromJson(await readProviderJson(response,false,[apiKey,input.text]));
  return readVoiceStream(response);
}

export function validateNativeSingleVideoProfile(profile: {protocol: string; endpoint: string; model?: string}): void {
  if(profile.protocol !== 'dashscope-happywan') throw new AuthError('SINGLE_VIDEO_PROTOCOL_REQUIRED','原生整片仅支持HappyWan，不会切换模型；本次未提交生成');
  if (profile.model !== undefined && !['happywan', 'happywan-prime', 'happywan-prime-us'].includes(profile.model)) throw new AuthError('HAPPYWAN_MODEL_UNSUPPORTED', '原生整片仅支持 happywan、happywan-prime、happywan-prime-us；本次未提交生成');
  const message='HappyWan基础地址校验未通过：请使用真实业务空间与地域的专属Endpoint根地址或/api/v1；本次未提交生成，不会自动改写配置';
  let endpoint: URL;
  try { endpoint=new URL(profile.endpoint); }
  catch { throw new AuthError('INVALID_HAPPYWAN_ENDPOINT',message); }
  // 官方的WorkspaceId是完整DNS标签，真实业务空间通常为ws-开头，不能写死成workspace-。
  const officialHost=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.][a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.]maas[.]aliyuncs[.]com$/i;
  if(!isAllowedReferenceEndpoint(profile.endpoint) || !officialHost.test(endpoint.hostname) || !['','/','/api/v1','/api/v1/'].includes(endpoint.pathname) || endpoint.port)
    throw new AuthError('INVALID_HAPPYWAN_ENDPOINT',message);
}

export function createReferenceProvider(profile: ReferenceProviderProfile, fetchImpl: FetchLike = fetch): AdaptedReferenceProvider {
  if (!isAllowedReferenceEndpoint(profile.endpoint)) throw new Error('reference endpoint must be a public HTTPS URL');
  return new ReferenceProviderAdapter(profile, fetchImpl);
}

class ReferenceProviderAdapter implements AdaptedReferenceProvider {
  readonly configured = true;
  readonly endpointOrigin: string;
  constructor(public readonly profile: ReferenceProviderProfile, private readonly fetchImpl: FetchLike) {
    this.endpointOrigin = new URL(profile.endpoint).origin;
  }

  get name(): 'cosyvoice' | 'wan' {
    return this.profile.role === 'voice' ? 'cosyvoice' : 'wan';
  }

  get protocol(): ReferenceProtocol { return this.profile.protocol; }

  private async request(path: string, body?: Record<string, unknown>, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(endpointUrl(this.profile.endpoint, path), {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${this.profile.apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const endpoint=new URL(this.profile.endpoint);
    // 业务空间专属域名同属官方原生接口；严格限定主机边界，避免把相似网关误判为官方。
    const trustedNative=this.profile.protocol!=='reference-v1' && endpoint.protocol==='https:' && !endpoint.port && (['dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com','dashscope-us.aliyuncs.com','dashscope-pre.aliyuncs.com','maas.aliyuncs.com'].includes(endpoint.hostname) || /^ws-[a-z0-9]+[.](?:cn-beijing|ap-southeast-1|cn-hongkong|ap-northeast-1|eu-central-1)[.]maas[.]aliyuncs[.]com$/.test(endpoint.hostname));
    const input=body?.input && typeof body.input==='object'?body.input as Record<string,unknown>:{};
    const privateText=[this.profile.apiKey,body?.prompt,body?.text,input.prompt,input.text].filter((value):value is string=>typeof value==='string' && !!value);
    return readProviderJson(response, trustedNative,privateText);
  }

  private async gateway(op: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.request('/reference-video', { op, model: this.profile.model, input });
    if (response.success !== true) throw new Error('reference-gateway-rejected');
    return response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? response.data as Record<string, unknown> : {};
  }

  async enrollVoice(input: ReferenceVoiceEnrollmentInput) {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('voice.enroll', { audioUrl: input.audioUrl, prefix: input.prefix });
      const providerId = text(data.voiceId ?? data.providerId, 'voice-id');
      await input.onCreated?.(providerId);
      return { providerId, status: voiceStatus(data.status, true) };
    }
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    const response = await this.request('/api/v1/services/audio/tts/customization', {
      model: 'voice-enrollment', input: { action: 'create_voice', target_model: input.model, audio: input.audioUrl, prefix: input.prefix },
    });
    const providerId = text(outputOf(response).voice_id, 'voice-id');
    await input.onCreated?.(providerId);
    return { providerId, status: await this.queryVoice(providerId) };
  }

  async queryVoice(providerId: string): Promise<'OK' | 'DEPLOYING' | 'UNDEPLOYED'> {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('voice.status', { voiceId: providerId });
      return voiceStatus(data.status);
    }
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    const detail = await this.request('/api/v1/services/audio/tts/customization', { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: providerId } });
    return voiceStatus(outputOf(detail).status);
  }

  async queryVoiceDetails(providerId: string) {
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    const detail = await this.request('/api/v1/services/audio/tts/customization', { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: providerId } });
    const output = outputOf(detail);
    return { status: voiceStatus(output.status), targetModel: text(output.target_model, 'voice-target-model') };
  }

  async deleteVoice(providerId: string): Promise<void> {
    if (this.profile.protocol === 'reference-v1') { await this.gateway('voice.delete', { voiceId: providerId }); return; }
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    await this.request('/api/v1/services/audio/tts/customization', { model: 'voice-enrollment', input: { action: 'delete_voice', voice_id: providerId } });
  }

  async previewVoice(input: { model: string; providerId: string; text: string }) {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('voice.preview', { voiceId: input.providerId, text: input.text });
      return { assetUrl: text(data.assetUrl ?? data.contentURL, 'audio-url') };
    }
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    return synthesizeDashScopeVoice(this.profile.endpoint, this.profile.apiKey, input, this.fetchImpl);
  }

  async generateFrame(input: { imageDataUrls: string[]; prompt: string; aspectRatio?: '9:16'|'16:9' }): Promise<string> {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('shot.frame', { imageDataUrls: input.imageDataUrls, prompt: input.prompt });
      return text(data.contentURL ?? data.assetUrl, 'frame-url');
    }
    if (this.profile.protocol !== 'dashscope-image') throw new Error('unsupported-provider-operation');
    const { generateReferenceFrame } = await import('./referenceFrame');
    return generateReferenceFrame({ imageDataUrls: input.imageDataUrls, prompt: input.prompt, ...(input.aspectRatio ? {aspectRatio:input.aspectRatio} : {}), apiKey: this.profile.apiKey, baseUrl: this.profile.endpoint, model: this.profile.model }, { fetch: this.fetchImpl });
  }

  async submitShot(input: ReferenceSubmitShotInput) {
    if(input.nativeAudio) {
      validateNativeSingleVideoProfile(this.profile);
      if (!Number.isInteger(input.durationSec) || input.durationSec !== -1 && (input.durationSec! < 2 || input.durationSec! > 45)) throw new Error('整片时长必须为-1或2～45秒整数');
      const capabilities = getReferenceVideoCapabilities(this.profile.model, input.resolution);
      if (!capabilities.resolutions.includes(input.resolution) || input.aspectRatio !== undefined && !capabilities.aspectRatios.includes(input.aspectRatio)) throw new Error('当前原生模型不支持所选分辨率或画幅');
      if (!input.prompt?.trim() || input.prompt.length > 25000) throw new Error('整片提示词无效');
      if ((input.referenceImageDataUrls?.length || 0) > 49) throw new Error('参考图总数不能超过50张');
    } else {
      if (!['480P', '720P'].includes(input.resolution) || input.aspectRatio !== undefined && !['9:16', '16:9'].includes(input.aspectRatio) || input.durationSec === -1) {
        throw new Error('当前协议不支持所选分辨率、画幅或智能时长参数，不会自动降档');
      }
    }
    const referenceVideoDataUrls = validateReferenceVideoDataUrls(input.referenceVideoDataUrls);
    if (referenceVideoDataUrls.length && this.profile.protocol !== 'dashscope-happywan') throw Object.assign(new Error('当前视频协议尚未适配参考视频，请移除参考视频或明确选择已适配协议；不会自动忽略或更换供应商。'), {code:'REFERENCE_VIDEO_UNSUPPORTED'});
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('shot.submit', { imageUrl: input.imageUrl, audioUrl: input.audioUrl, resolution: input.resolution });
      return { taskId: text(data.taskId, 'task-id') };
    }
    if (this.profile.protocol === 'dashscope-happywan') {
      if (input.riskConfirmed !== true) throw new Error('reference-audio-risk-confirmation-required');
      const getPolicy = () => this.request('/api/v1/uploads?action=getPolicy&model='+encodeURIComponent(this.profile.model));
      const nativeMedia = input.nativeAudio ? await uploadNativeReferenceInputs({ imageUrl: input.imageUrl, audioUrl: input.audioUrl, referenceImageDataUrls: input.referenceImageDataUrls }, getPolicy, this.fetchImpl) : undefined;
      const videoUrls = await uploadReferenceVideos(referenceVideoDataUrls, getPolicy, this.fetchImpl);
      const response = await this.request('/api/v1/services/aigc/video-generation/video-synthesis', {
        model: this.profile.model,
        input: { ...(input.prompt ? {prompt:input.prompt} : {}), media: [{ type: 'reference_image', url: nativeMedia?.imageUrl ?? input.imageUrl }, { type: 'reference_audio', url: nativeMedia?.audioUrl ?? input.audioUrl }, ...(nativeMedia?.referenceImageUrls ?? []).map(url=>({type:'reference_image',url})), ...videoUrls.map(url => ({type:'reference_video',url}))] },
        parameters: { reference_task_type: 'reference', audio: true, ...(input.nativeAudio ? {watermark:false} : {}), resolution: input.resolution, ...(input.aspectRatio ? {ratio:input.aspectRatio} : {}), ...((input.nativeAudio ? input.durationSec !== undefined : Boolean(input.durationSec)) ? {duration:input.nativeAudio ? input.durationSec : Math.max(2,Math.ceil(input.durationSec!))} : {}) },
      }, { 'X-DashScope-Async': 'enable', ...(videoUrls.length || nativeMedia?.ossResourceResolve ? {'X-DashScope-OssResourceResolve':'enable'} : {}) });
      return { taskId: text(outputOf(response).task_id, 'task-id') };
    }
    if (this.profile.protocol !== 'dashscope-wan-s2v') throw new Error('unsupported-provider-operation');
    const media = await uploadReferenceS2VInputs(input, () => this.request('/api/v1/uploads?action=getPolicy&model=' + encodeURIComponent(this.profile.model)), this.fetchImpl);
    const response = await this.request('/api/v1/services/aigc/image2video/video-synthesis', {
      model: this.profile.model, input: { image_url: media.imageUrl, audio_url: media.audioUrl }, parameters: { resolution: input.resolution },
    }, { 'X-DashScope-Async': 'enable', ...(media.ossResourceResolve ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}) });
    return { taskId: text(outputOf(response).task_id, 'task-id') };
  }

  async inspectShot(taskId: string) {
    if(!['dashscope-happywan','dashscope-wan-s2v'].includes(this.profile.protocol))throw new Error('当前协议不支持原任务只读核验');
    const response=await this.request('/api/v1/tasks/'+encodeURIComponent(taskId));
    const output=outputOf(response);
    if(output.task_id!==taskId || !['PENDING','RUNNING','SUCCEEDED','FAILED','CANCELED'].includes(String(output.task_status)))throw new Error('供应商未确认该任务存在，原绑定保持不变');
    // 官方查询并不保证返回model；如有返回必须匹配，其余输入由用户在供应商后台明确核对。
    if(response.model!==undefined && response.model!==this.profile.model)throw new Error('原供应商任务模型不匹配');
    return {taskId,status:['FAILED','CANCELED'].includes(String(output.task_status))?'failed' as const:'pending' as const};
  }

  async pollShot(taskId: string) {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('shot.poll', { taskId });
      const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
      if (status === 'succeeded') return { status: 'succeeded' as const, assetUrl: text(data.assetUrl ?? data.contentURL, 'video-url') };
      if (status === 'failed' || status === 'canceled' || status === 'cancelled') return { status: 'failed' as const };
      return { status: 'pending' as const };
    }
    const response = await this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
    const output = outputOf(response);
    if (output.task_status === 'SUCCEEDED') {
      const assetUrl = this.profile.protocol === 'dashscope-happywan' ? output.video_url : output.results && typeof output.results === 'object' ? (output.results as Record<string, unknown>).video_url : undefined;
      if (!approvedDashScopeAsset(assetUrl)) throw new Error('provider-missing-video-url');
      return { status: 'succeeded' as const, assetUrl };
    }
    if (output.task_status === 'UNKNOWN') return { status: 'failed' as const, errorCode: 'PROVIDER_TASK_UNKNOWN', message: '供应商任务不存在或状态未知，请核对原任务及地域；不会自动重新生成。' };
    if (output.task_status === 'FAILED' || output.task_status === 'CANCELED') return { status: 'failed' as const };
    if (output.task_status === 'PENDING' || output.task_status === 'RUNNING') return { status: 'pending' as const };
    throw new Error('provider-unknown-task-status');
  }
}
