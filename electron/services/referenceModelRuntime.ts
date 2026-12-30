import crypto from 'node:crypto';
import { getReferenceVideoCapabilities } from '../shared/referenceVideoCapabilities';
import type { ReferenceAspectRatio, ReferenceResolution } from '../../src/types/referenceProject';
import { safeProviderFailure, providerFailureMessage, type ReferenceProviderFailure } from './referenceProviderFailure';
import fs from 'node:fs';
import path from 'node:path';
import { AuthError } from './authError';
import { createReferenceDiagnostics, referenceDiagnosticAction, type ReferenceDiagnosticOptions } from './referenceDiagnostics';
import { downloadReferenceAsset, generateReferenceFrame, MAX_REFERENCE_FRAME_IMAGES } from './referenceFrame';
import type { ReferenceRole, ReferenceRouting, ReferenceProtocol, ResolvedReferenceModel } from './referenceProviderTypes';
import { createReferenceProvider, validateNativeSingleVideoProfile, isAllowedReferenceEndpoint, ReferenceProviderResponseError, synthesizeDashScopeVoice, type AdaptedReferenceProvider, type ReferenceSubmitShotInput } from './referenceProviderAdapter';
import { validateReferenceRouting } from './referenceProviderRouting';
import { uploadReferenceS2VInputs, validateReferenceS2VInputs, validateReferenceVideoDataUrls } from './referenceVideoUpload';

export type ReferenceOp =
  | 'capabilities' | 'consent.get' | 'consent.set' | 'voice.enroll' | 'voice.status' | 'voice.binding' | 'voice.recover' | 'voice.preview'
  | 'shot.audio' | 'shot.frame' | 'shot.submit' | 'shot.recover' | 'shot.poll' | 'asset.get' | 'asset.register' | 'frame.register' | 'request.status' | 'workflow.check';
type Scope = 'portrait' | 'voice';
type ProviderName = 'cosyvoice' | 'wan';
type AssetKind = 'audio' | 'frame' | 'video';

export type ReferenceVoiceSynthesisResult = { assetUrl: string; audioDataUrl?: never } | { audioDataUrl: string; assetUrl?: never };

export interface ReferenceVoiceEnrollmentInput {
  model: string; audioUrl: string; prefix: string;
  onCreated?: (providerId: string) => void | Promise<void>;
}

export interface ReferenceProvider {
  readonly name: ProviderName;
  readonly configured: boolean;
  enrollVoice(input: ReferenceVoiceEnrollmentInput): Promise<{ providerId: string; status: 'OK' | 'DEPLOYING' | 'UNDEPLOYED' }>;
  queryVoice?(providerId: string): Promise<'OK' | 'DEPLOYING' | 'UNDEPLOYED'>;
  deleteVoice(providerId: string): Promise<void>;
  previewVoice(input: { model: string; providerId: string; text: string }): Promise<ReferenceVoiceSynthesisResult>;
  submitShot(input: ReferenceSubmitShotInput): Promise<{ taskId: string }>;
  inspectShot?(taskId: string): Promise<{taskId:string;status:'pending'|'failed'}>;
  pollShot(taskId: string): Promise<{ status: 'pending' | 'succeeded' | 'failed'; assetUrl?: string; errorCode?: string; message?: string }>;
}

interface MediaHost {
  readonly configured: boolean;
  put(ownerId: string, scope: Scope, dataUrl: string): string;
  resolve?(ownerId: string, location: string): string;
  revoke(ownerId: string, scope: Scope): void;
}

export type ReferenceResult =
  | { success: true; data: Record<string, unknown> }
  | { success: false; error: { code: string; message: string; providerFailure?: ReferenceProviderFailure } };

interface Consent { granted: boolean; noticeVersion: string; purpose: string; updatedAt: string; }
interface Asset { id: string; ownerId: string; kind: AssetKind; url?: string; contentPath?: string; mimeType?: string; profileId?: string; status: 'ready' | 'deleted'; }
interface Voice { id: string; ownerId: string; providerId: string; model: string; profileId?: string; status: 'pending' | 'ready' | 'failed' | 'deleting' | 'deleted'; }
interface Shot { id: string; ownerId: string; audioAssetId: string; frameAssetId: string; providerTaskId: string; profileId?: string; status: 'submitted' | 'succeeded' | 'failed' | 'revoked'; resultAssetId?: string; errorCode?: string; message?: string; }
interface IdempotencyEntry { ownerId: string; op: ReferenceOp; fingerprint: string; status: 'pending' | 'done'; response?: ReferenceResult; }
interface Store { version: 1; consents: Record<string, Partial<Record<Scope, Consent>>>; assets: Record<string, Asset>; voices: Record<string, Voice>; shots: Record<string, Shot>; idempotency: Record<string, IdempotencyEntry>; }

export interface ReferenceCloudOptions extends ReferenceDiagnosticOptions {
  dataDirectory: string;
  mediaHost?: MediaHost;
  providers?: ReferenceProvider[];
  maxInlineBytes?: number;
  defaultMaterialUse?: boolean;
  generateFrame?: typeof generateReferenceFrame;
  downloadAsset?: typeof downloadReferenceAsset;
  providerFetch?: typeof fetch;
}

class ProviderNotConfiguredError extends Error {}
const OPS = new Set<ReferenceOp>(['capabilities', 'consent.get', 'consent.set', 'voice.enroll', 'voice.status', 'voice.binding', 'voice.recover', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit', 'shot.recover', 'shot.poll', 'asset.get', 'asset.register', 'frame.register', 'request.status', 'workflow.check']);
const COST_OPS = new Set<ReferenceOp>(['voice.enroll', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit']);
const MUTATING_OPS = new Set<ReferenceOp>(['asset.register', 'frame.register', 'consent.set', 'voice.enroll', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit']);
const makeId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isProviderAssetUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash &&
      /^(?:dashscope-[a-z0-9-]+\.oss-(?:accelerate|cn-[a-z0-9-]+)\.aliyuncs\.com|dashscope-result-[a-z0-9-]+\.oss-cn-[a-z0-9-]+\.aliyuncs\.com)$/i.test(url.hostname);
  } catch { return false; }
};

const ROLE_PROTOCOLS: Record<ReferenceRole, Set<ReferenceProtocol>> = {
  voice: new Set(['dashscope-cosyvoice', 'reference-v1']),
  frame: new Set(['dashscope-image', 'reference-v1']),
  video: new Set(['dashscope-happywan', 'dashscope-wan-s2v', 'reference-v1']),
};

function resolveProfile(routing: ReferenceRouting | undefined, role: ReferenceRole, explicitId?: unknown): { id: string; profile: ResolvedReferenceModel } | undefined {
  if (!routing) return undefined;
  const id = typeof explicitId === 'string' && explicitId.trim() ? explicitId.trim() : routing.active[role];
  if (!id) return undefined;
  const profile = routing.profiles[id];
  if (!profile && typeof explicitId === 'string' && explicitId.trim()) throw new AuthError('INVALID_REFERENCE_ROUTING', '该音色或任务绑定的历史模型配置已丢失，请恢复原接口、模型和密钥，或在本人音色区点击“检查/恢复音色绑定”进行核验；不会改用当前配置或自动重新提交。');
  if (!profile || profile.role !== role || !ROLE_PROTOCOLS[role].has(profile.protocol) || !profile.model || !profile.apiKey || !isAllowedReferenceEndpoint(profile.endpoint)) {
    throw new AuthError('INVALID_REFERENCE_ROUTING', `${role} profile 配置无效`);
  }
  return { id, profile };
}

export class DashScopeReferenceProvider implements ReferenceProvider {
  readonly configured: boolean;
  private readonly baseUrl?: URL;
  constructor(
    public readonly name: ProviderName,
    baseUrl: string | undefined,
    private readonly apiKey: string | undefined,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (baseUrl) {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
        throw new Error('DASHSCOPE_BASE_URL must be an HTTPS origin');
      }
      if (!/^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(parsed.hostname)) {
        throw new Error('DASHSCOPE_BASE_URL must be the Beijing workspace host');
      }
      this.baseUrl = parsed;
    }
    this.configured = Boolean(this.baseUrl && apiKey);
  }

  private async request(endpoint: string, method: 'GET' | 'POST', body?: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Record<string, any>> {
    if (!this.configured || !this.baseUrl || !this.apiKey) throw new ProviderNotConfiguredError();
    const response = await this.fetchImpl(new URL(endpoint, this.baseUrl), {
      method,
      redirect: 'error',
      headers: { Authorization: `Bearer ${this.apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`provider-http-${response.status}`);
    if (!isRecord(value)) throw new Error('provider-invalid-response');
    return value;
  }

  async enrollVoice(input: ReferenceVoiceEnrollmentInput) {
    if (this.name !== 'cosyvoice') throw new Error('unsupported-provider-operation');
    const response = await this.request('/api/v1/services/audio/tts/customization', 'POST', {
      model: 'voice-enrollment',
      input: { action: 'create_voice', target_model: input.model, audio: input.audioUrl, prefix: input.prefix },
    });
    const providerId = response.output?.voice_id;
    if (typeof providerId !== 'string' || !providerId) throw new Error('provider-missing-voice-id');
    await input.onCreated?.(providerId);
    const detail = await this.request('/api/v1/services/audio/tts/customization', 'POST', {
      model: 'voice-enrollment', input: { action: 'query_voice', voice_id: providerId },
    });
    const status = detail.output?.status;
    if (status !== 'OK' && status !== 'DEPLOYING' && status !== 'UNDEPLOYED') throw new Error('provider-missing-voice-status');
    return { providerId, status };
  }

  async queryVoice(providerId: string): Promise<'OK' | 'DEPLOYING' | 'UNDEPLOYED'> {
    if (this.name !== 'cosyvoice') throw new Error('unsupported-provider-operation');
    const detail = await this.request('/api/v1/services/audio/tts/customization', 'POST', { model: 'voice-enrollment', input: { action: 'query_voice', voice_id: providerId } });
    const status = detail.output?.status;
    if (status !== 'OK' && status !== 'DEPLOYING' && status !== 'UNDEPLOYED') throw new AuthError('VOICE_STATUS_UNKNOWN', '供应商返回未知音色状态');
    return status;
  }

  async deleteVoice(providerId: string) {
    if (this.name !== 'cosyvoice') throw new Error('unsupported-provider-operation');
    await this.request('/api/v1/services/audio/tts/customization', 'POST', {
      model: 'voice-enrollment', input: { action: 'delete_voice', voice_id: providerId },
    });
  }

  async previewVoice(input: { model: string; providerId: string; text: string }) {
    if (this.name !== 'cosyvoice') throw new Error('unsupported-provider-operation');
    if (!this.configured || !this.baseUrl || !this.apiKey) throw new ProviderNotConfiguredError();
    return synthesizeDashScopeVoice(this.baseUrl.toString(), this.apiKey, input, this.fetchImpl);
  }

  async submitShot(input: { imageUrl: string; audioUrl: string; resolution: '480P' | '720P' }) {
    if (this.name !== 'wan') throw new Error('unsupported-provider-operation');
    const media = await uploadReferenceS2VInputs(input, () => this.request('/api/v1/uploads?action=getPolicy&model=' + encodeURIComponent(this.model), 'GET'), this.fetchImpl);
    const response = await this.request(
      '/api/v1/services/aigc/image2video/video-synthesis',
      'POST',
      { model: this.model, input: { image_url: media.imageUrl, audio_url: media.audioUrl }, parameters: { resolution: input.resolution } },
      { 'X-DashScope-Async': 'enable', ...(media.ossResourceResolve ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}) },
    );
    const taskId = response.output?.task_id;
    if (typeof taskId !== 'string' || !taskId) throw new Error('provider-missing-task-id');
    return { taskId };
  }

  async pollShot(taskId: string) {
    if (this.name !== 'wan') throw new Error('unsupported-provider-operation');
    const response = await this.request(`/api/v1/tasks/${encodeURIComponent(taskId)}`, 'GET');
    const status = response.output?.task_status;
    if (status === 'SUCCEEDED') {
      const assetUrl = response.output?.results?.video_url;
      if (!isProviderAssetUrl(assetUrl)) throw new Error('provider-missing-video-url');
      return { status: 'succeeded' as const, assetUrl };
    }
    if (status === 'UNKNOWN') return { status: 'failed' as const, errorCode: 'PROVIDER_TASK_UNKNOWN', message: '供应商任务不存在或状态未知，请核对原任务及地域；不会自动重新生成。' };
    if (status === 'FAILED' || status === 'CANCELED') return { status: 'failed' as const };
    if (status === 'PENDING' || status === 'RUNNING') return { status: 'pending' as const };
    throw new Error('provider-unknown-task-status');
  }
}

export class ReferenceCloudService {
  private readonly file: string;
  private readonly diagnostics: ReturnType<typeof createReferenceDiagnostics>;
  private readonly assetDirectory: string;
  private readonly store: Store;
  private readonly maxInlineBytes: number;
  private readonly defaultMaterialUse: boolean;
  private readonly mediaHost?: MediaHost;
  private readonly providers: Map<ProviderName, ReferenceProvider>;
  private readonly providerFetch: typeof fetch;
  private readonly generateFrame: typeof generateReferenceFrame;
  private readonly downloadAssetHelper: typeof downloadReferenceAsset;

  constructor(options: ReferenceCloudOptions) {
    this.diagnostics = createReferenceDiagnostics(options);
    this.file = path.join(options.dataDirectory, 'reference-cloud.json');
    this.assetDirectory = path.join(options.dataDirectory, 'reference-assets');
    this.maxInlineBytes = options.maxInlineBytes ?? 2 * 1024 * 1024;
    this.defaultMaterialUse = options.defaultMaterialUse === true;
    this.mediaHost = options.mediaHost;
    this.generateFrame = options.generateFrame ?? generateReferenceFrame;
    this.downloadAssetHelper = options.downloadAsset ?? downloadReferenceAsset;
    this.providerFetch = options.providerFetch ?? fetch;
    this.store = this.loadStore();
    const workspace = process.env.DASHSCOPE_BASE_URL;
    const providers = options.providers || [
      new DashScopeReferenceProvider('cosyvoice', workspace, process.env.DASHSCOPE_API_KEY, process.env.COSYVOICE_MODEL || 'cosyvoice-v3.5-plus', this.providerFetch),
      new DashScopeReferenceProvider('wan', workspace, process.env.DASHSCOPE_API_KEY, process.env.WAN_MODEL || 'wan2.2-s2v', this.providerFetch),
    ];
    this.providers = new Map(providers.map(provider => [provider.name, provider]));
  }

  private emptyStore(): Store { return { version: 1, consents: {}, assets: {}, voices: {}, shots: {}, idempotency: {} }; }

  private loadStore(): Store {
    if (!fs.existsSync(this.file)) return this.emptyStore();
    let value: unknown;
    try { value = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { throw new Error('REFERENCE_STATE_CORRUPT'); }
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.consents) || !isRecord(value.assets) ||
        !isRecord(value.voices) || !isRecord(value.shots) || !isRecord(value.idempotency)) throw new Error('REFERENCE_STATE_CORRUPT');
    return value as unknown as Store;
  }

  private persist(): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, JSON.stringify(this.store), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  private string(value: unknown, field: string, max = 300): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new AuthError('INVALID_REQUEST', `${field} 无效`);
    return value.trim();
  }

  private dataUrl(value: unknown, field: string, expected: 'image' | 'audio'): string {
    const result = this.string(value, field, this.maxInlineBytes * 2);
    const kind = expected === 'image' ? 'image\\/(png|jpeg|webp)' : 'audio\\/(wav|x-wav|mpeg|mp3|mp4)';
    if (!new RegExp(`^data:${kind};base64,[A-Za-z0-9+/=]+$`, 'i').test(result) || Buffer.byteLength(result) > this.maxInlineBytes) {
      throw new AuthError('INVALID_ASSET', `${field} 必须是限额内的 ${expected} data URL`);
    }
    return result;
  }

  private requireConsent(ownerId: string, scope: Scope): void {
    if (!this.defaultMaterialUse && !this.store.consents[ownerId]?.[scope]?.granted) throw new AuthError('CONSENT_REQUIRED', `缺少 ${scope} 同意`);
  }

  private provider(name: ProviderName): ReferenceProvider {
    const provider = this.providers.get(name);
    if (!provider?.configured) throw new ProviderNotConfiguredError();
    return provider;
  }

  private routedProvider(role: ReferenceRole, routing: ReferenceRouting | undefined, explicitId?: unknown): { provider: ReferenceProvider; profileId?: string; endpointOrigin?: string } {
    const resolved = resolveProfile(routing, role, explicitId);
    if (!resolved) {
      if (routing) throw new ProviderNotConfiguredError();
      return { provider: this.provider(role === 'voice' ? 'cosyvoice' : 'wan') };
    }
    const provider = createReferenceProvider(resolved.profile, this.providerFetch);
    return { provider, profileId: resolved.id, endpointOrigin: new URL(resolved.profile.endpoint).origin };
  }

  private snapshotProvider(role: ReferenceRole, routing: ReferenceRouting | undefined, profileId?: string): { provider: ReferenceProvider; endpointOrigin?: string } {
    if (profileId) {
      if (!routing) throw new ProviderNotConfiguredError();
      const routed = this.routedProvider(role, routing, profileId);
      return { provider: routed.provider, endpointOrigin: routed.endpointOrigin };
    }
    return { provider: this.provider(role === 'voice' ? 'cosyvoice' : 'wan') };
  }

  private bindingId(routing: ReferenceRouting | undefined, role: ReferenceRole, explicitId?: unknown): string | undefined {
    if (!routing) return undefined;
    const id = typeof explicitId === 'string' && explicitId.trim() ? explicitId.trim() : routing.active[role];
    return id || '__unconfigured__';
  }

  private validateRequest(input: Record<string, unknown>, op: ReferenceOp): string | undefined {
    if (!MUTATING_OPS.has(op) && op !== 'shot.poll') return undefined;
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (!requestId || !/^[A-Za-z0-9._:-]{1,160}$/.test(requestId)) throw new AuthError('INVALID_REQUEST', 'requestId 必填且格式无效');
    if (COST_OPS.has(op) && input.costConfirmed !== true) throw new AuthError('COST_CONFIRMATION_REQUIRED', '必须明确确认本次云端费用');
    return requestId;
  }

  private async runOnce(
    ownerId: string,
    input: Record<string, unknown>,
    op: ReferenceOp,
    validate: () => void,
    action: () => Promise<ReferenceResult>,
    bindingId?: string,
  ): Promise<ReferenceResult> {
    const requestId = this.validateRequest(input, op)!;
    validate();
    const key = `${ownerId}:${requestId}`;
    const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({ op, ...input, requestId: undefined, bindingId })).digest('hex');
    const old = this.store.idempotency[key];
    if (old) {
      if (old.op !== op || old.fingerprint !== requestFingerprint) throw new AuthError('IDEMPOTENCY_CONFLICT', 'requestId 已用于其他请求');
      if (old.status === 'pending') return this.fail('SUBMISSION_UNKNOWN', '请求可能已到达供应商；为避免重复计费，不会自动重发');
      return clone(old.response!);
    }
    this.store.idempotency[key] = { ownerId, op, fingerprint: requestFingerprint, status: 'pending' };
    this.persist();
    let response: ReferenceResult;
    try { response=await action(); } catch(error) {
      const details=error instanceof ReferenceProviderResponseError?safeProviderFailure(error.providerFailure):undefined;
      if(details?.disposition!=='rejected')throw error;
      response=this.fail('PROVIDER_REJECTED',providerFailureMessage(details),details);
      this.diagnostics.failure('reference.model.failed',op,error,'PROVIDER_REJECTED');
    }
    this.store.idempotency[key] = { ownerId, op, fingerprint: requestFingerprint, status: 'done', response: clone(response) };
    this.persist();
    return response;
  }

  private providerInput(ownerId: string, location: string): string {
    return this.mediaHost?.resolve ? this.mediaHost.resolve(ownerId, location) : location;
  }

  private addAsset(ownerId: string, kind: AssetKind, url: string, profileId?: string): Asset {
    const asset: Asset = { id: makeId('asset'), ownerId, kind, ...(profileId ? { profileId } : {}), status: 'ready', url };
    this.store.assets[asset.id] = asset;
    return asset;
  }

  private savePrivateContent(ownerId: string, kind: AssetKind, content: string, profileId?: string): Asset {
    const match = /^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/.exec(content);
    if (!match) throw new AuthError('INVALID_ASSET', '供应商素材格式无效');
    const bytes = Buffer.from(match[2], 'base64');
    const asset: Asset = { id: makeId('asset'), ownerId, kind, ...(profileId ? { profileId } : {}), status: 'ready' };
    fs.mkdirSync(this.assetDirectory, { recursive: true, mode: 0o700 });
    const filePath = path.join(this.assetDirectory, `${asset.id}.bin`);
    fs.writeFileSync(filePath, bytes, { mode: 0o600, flag: 'wx' });
    asset.contentPath = filePath;
    asset.mimeType = match[1];
    this.store.assets[asset.id] = asset;
    return asset;
  }

  private voiceBinding(voice: Voice, routing?: ReferenceRouting): { voiceId: string; missing: boolean; canRecover: boolean; previousProfileId?: string; candidate?: { profileId: string; endpoint: string; model: string }; reason?: string } {
    const missing = Boolean(voice.profileId && !Object.prototype.hasOwnProperty.call(routing?.profiles || {}, voice.profileId));
    if (!missing) return { voiceId: voice.id, missing: false, canRecover: false };
    const base = { voiceId: voice.id, missing: true, canRecover: false, previousProfileId: voice.profileId };
    const candidate = resolveProfile(routing, 'voice');
    if (!candidate) return { ...base, reason: '请先在大模型设置中恢复本人音色的原业务空间、地域、模型和密钥，再检查绑定。' };
    const endpoint = new URL(candidate.profile.endpoint);
    // 原配置丢失后无法推断原供应商；只允许用户确认官方业务空间，再只读核验账号可见性和目标模型。
    const official = /^[a-z0-9-]+[.](?:cn-beijing|ap-southeast-1)[.]maas[.]aliyuncs[.]com$/i.test(endpoint.hostname) && !endpoint.port && ['/', '/api/v1', '/api/v1/'].includes(endpoint.pathname);
    if (candidate.profile.protocol !== 'dashscope-cosyvoice' || !official) return { ...base, reason: '受控恢复仅支持百炼官方业务空间（北京或新加坡）；请先恢复原接口和地域。不会向自选网关发送旧音色编号。' };
    if (candidate.profile.model !== voice.model) return { ...base, reason: '当前本人音色模型与历史音色目标模型不一致，请先在设置中恢复原模型，再检查绑定。' };
    return { ...base, canRecover: true, candidate: { profileId: candidate.id, endpoint: candidate.profile.endpoint, model: candidate.profile.model } };
  }

  async execute(ownerId: string, input: Record<string, unknown>, routingInput?: unknown): Promise<ReferenceResult> {
    try {
      const op = this.string(input.op, 'op', 40) as ReferenceOp;
      if (!OPS.has(op)) return this.fail('UNKNOWN_OPERATION', '不支持的 op');
      let routing: ReferenceRouting | undefined;
      try { routing = routingInput === undefined ? undefined : validateReferenceRouting(routingInput); }
      catch { throw new AuthError('INVALID_REFERENCE_ROUTING', 'reference routing is invalid'); }
      this.validateRequest(input, op);
      if (op === 'capabilities') {
        const voice = routing && input.mode !== 'single-pass' ? resolveProfile(routing, 'voice') : undefined;
        const frame = routing && input.mode !== 'single-pass' ? resolveProfile(routing, 'frame') : undefined;
        const video = routing ? resolveProfile(routing, 'video') : undefined;
        let singleVideoError: {code:string;message:string}|undefined;
        if(input.mode==='single-pass' && video){
          try { validateNativeSingleVideoProfile(video.profile); }
          catch(error){
            if(!(error instanceof AuthError))throw error;
            singleVideoError={code:error.code,message:error.message};
          }
        }
        return { success: true, data: {
          routingVersion: 1, completeWorkflowVersion: 1, singleVideoWorkflowVersion: 1,
          // 能力查询只报告本地就绪状态，不阻断历史requestId的只读查询。
          ...(input.mode==='single-pass'?{singleVideoReady:Boolean(video) && !singleVideoError,...(singleVideoError?{singleVideoError}:{})}:{}),
          profileIds: { voice: voice?.id, frame: frame?.id, video: video?.id },
          videoProtocol: video?.profile.protocol || 'dashscope-wan-s2v', frameProtocol: frame?.profile.protocol || 'dashscope-image',
          frameMaxImages: frame?.profile.protocol === 'reference-v1' ? 10 : MAX_REFERENCE_FRAME_IMAGES,
          videoRiskRequired: video?.profile.protocol === 'dashscope-happywan',
          referenceVideoSupported: video?.profile.protocol === 'dashscope-happywan',
          providers: routing ? { cosyvoice: Boolean(voice), wan: Boolean(video) } : { cosyvoice: this.providers.get('cosyvoice')?.configured === true, wan: this.providers.get('wan')?.configured === true },
          mediaHost: this.mediaHost?.configured === true,
          frameGeneration: routing ? Boolean(frame) : Boolean(process.env.DASHSCOPE_API_KEY && process.env.DASHSCOPE_BASE_URL),
          models: routing ? { voice: voice?.profile.model || '', frame: frame?.profile.model || '', video: video?.profile.model || '' } : { voice: process.env.COSYVOICE_MODEL || 'cosyvoice-v3.5-plus', frame: process.env.REFERENCE_FRAME_MODEL || 'qwen-image-2.0-pro', video: process.env.WAN_MODEL || 'wan2.2-s2v' },
          warnings: [],
          supportedOps: [...OPS],
        } };
      }
      if(op==='workflow.check' && input.mode==='single-pass'){
        this.requireConsent(ownerId,'portrait');this.requireConsent(ownerId,'voice');
        const resolved=resolveProfile(routing,'video',input.videoProfileId);
        if(!resolved)throw new AuthError('INVALID_REFERENCE_ROUTING','请选择HappyWan业务空间专属模型配置');
        validateNativeSingleVideoProfile(resolved.profile);return {success:true,data:{ready:true}};
      }
      if(op==='workflow.check'){
        this.requireConsent(ownerId,'portrait');this.requireConsent(ownerId,'voice');
        const voice=this.store.voices[this.string(input.voiceId,'voiceId')];this.requireReadyVoice(ownerId,voice);
        const nativeEndpoint=(provider:ReferenceProvider)=>{const profile=(provider as Partial<AdaptedReferenceProvider>).profile;if(profile&&profile.protocol!=='reference-v1'&&!/^\/(?:api\/v1\/?)?$/.test(new URL(profile.endpoint).pathname))throw new AuthError('INVALID_NATIVE_ENDPOINT','原生音色/图像/视频接口不能使用compatible-mode地址，请恢复官方域名根地址或/api/v1；未提交收费生成');};
        nativeEndpoint(this.snapshotProvider('voice',routing,voice.profileId).provider);
        nativeEndpoint(this.routedProvider('video',routing,input.videoProfileId).provider);
        if(input.frameRequired===true)nativeEndpoint(this.routedProvider('frame',routing,input.frameProfileId).provider);
        return {success:true,data:{ready:true}};
      }
      if (op === 'request.status') {
        const requestId=this.string(input.requestId,'requestId',160);
        if(!/^[A-Za-z0-9._:-]{1,160}$/.test(requestId))throw new AuthError('INVALID_REQUEST','requestId格式无效');
        const receipt=this.store.idempotency[ownerId+':'+requestId];
        return {success:true,data:receipt ? {requestState:receipt.status, ...(receipt.status==='done'?{response:clone(receipt.response!)}:{})} : {requestState:'missing'}};
      }
      if(op === 'asset.register') {
        return await this.runOnce(ownerId,input,op,()=>{
          this.requireConsent(ownerId,'voice');this.dataUrl(input.dataUrl,'dataUrl','audio');
          if(!this.mediaHost?.configured)throw new AuthError('MEDIA_HOST_NOT_CONFIGURED','本地素材输入能力未就绪');
        },async()=>{
          const asset=this.addAsset(ownerId,'audio',this.mediaHost!.put(ownerId,'voice',String(input.dataUrl)));
          return {success:true,data:{assetId:asset.id}};
        });
      }
      if (op === 'frame.register') {
        return await this.runOnce(ownerId,input,op,()=>{
          this.requireConsent(ownerId,'portrait'); this.dataUrl(input.dataUrl,'dataUrl','image');
          if(!this.mediaHost?.configured)throw new AuthError('MEDIA_HOST_NOT_CONFIGURED','media host is not configured');
        },async()=>{
          const location=this.mediaHost!.put(ownerId,'portrait',String(input.dataUrl));
          const asset=this.addAsset(ownerId,'frame',location);
          return {success:true,data:{assetId:asset.id}};
        });
      }
      if (this.defaultMaterialUse && (op === 'consent.get' || op === 'consent.set')) {
        // 有效使用状态不等于历史同意记录；兼容旧请求时绝不调用撤回清理。
        const allowed = { granted: true, source: 'self-use-default' };
        return { success: true, data: { portrait: allowed, voice: allowed, consent: allowed, scope: input.scope, legacyControlIgnored: op === 'consent.set', voiceDeletionPending: this.voiceDeletionPending(ownerId) } };
      }
      if (op === 'consent.get') return { success: true, data: { portrait: this.store.consents[ownerId]?.portrait || { granted: false }, voice: this.store.consents[ownerId]?.voice || { granted: false }, voiceDeletionPending: this.voiceDeletionPending(ownerId) } };
      if (op === 'consent.set') {
        return await this.runOnce(ownerId, input, op, () => {
          this.string(input.scope, 'scope', 20);
          if (!['portrait', 'voice'].includes(String(input.scope)) || typeof input.granted !== 'boolean') throw new AuthError('INVALID_REQUEST', 'scope 或 granted 无效');
          this.string(input.noticeVersion, 'noticeVersion', 80); this.string(input.purpose, 'purpose', 300);
        }, async () => {
          const scope = input.scope as Scope;
          const consent: Consent = { granted: input.granted as boolean, noticeVersion: input.noticeVersion as string, purpose: input.purpose as string, updatedAt: new Date().toISOString() };
          this.store.consents[ownerId] ||= {}; this.store.consents[ownerId][scope] = consent;
          this.persist();
          const deletionPending = !consent.granted && await this.revoke(ownerId, scope, routing);
          return { success: true, data: { scope, consent, voiceDeletionPending: this.voiceDeletionPending(ownerId), ...(deletionPending ? { warning: '声音使用同意已撤回，但云端音色删除尚未完成；已禁止使用，请恢复原配置后显式重试撤回。' } : {}) } };
        });
      }
      if (op === 'voice.enroll') {
        const profileId = this.bindingId(routing, 'voice', input.profileId);
        return await this.runOnce(ownerId, input, op, () => {
          this.requireConsent(ownerId, 'voice');
          if (!this.mediaHost?.configured) throw new AuthError('MEDIA_HOST_NOT_CONFIGURED', 'media host is not configured');
          const routed = this.routedProvider('voice', routing, input.profileId);
          this.string(input.model || (routing ? resolveProfile(routing, 'voice', input.profileId)?.profile.model : process.env.COSYVOICE_MODEL || 'cosyvoice-v3.5-plus'), 'model', 100);
          this.dataUrl(input.audio, 'audio', 'audio');
          void routed;
        }, async () => {
          const routed = this.routedProvider('voice', routing, input.profileId);
          const model = this.string(input.model || (routing ? resolveProfile(routing, 'voice', input.profileId)!.profile.model : process.env.COSYVOICE_MODEL || 'cosyvoice-v3.5-plus'), 'model', 100);
          const audioUrl = this.mediaHost!.put(ownerId, 'voice', this.dataUrl(input.audio, 'audio', 'audio'));
          const prefix = 'u' + crypto.createHash('sha256').update(ownerId).digest('hex').slice(0, 8);
          const registration: { voice?: Voice } = {};
          // 创建标识一经取得就落盘；后续查询失败不能迫使用户重新创建收费音色。
          const rememberCreated = (providerId: string): Voice => {
            if (registration.voice) {
              if (registration.voice.providerId !== providerId) throw new AuthError('INVALID_ASSET', '供应商返回的音色标识不一致');
              return registration.voice;
            }
            const voice: Voice = { id: makeId('voice'), ownerId, providerId, model, profileId: routed.profileId, status: 'pending' };
            this.store.voices[voice.id] = voice;
            this.persist();
            registration.voice = voice;
            return voice;
          };
          let result: Awaited<ReturnType<ReferenceProvider['enrollVoice']>> | undefined;
          let queryFailed = false;
          try {
            result = await routed.provider.enrollVoice({ model, audioUrl: this.providerInput(ownerId, audioUrl), prefix, onCreated: id => { rememberCreated(id); } });
          } catch (error) {
            if (!registration.voice) throw error;
            queryFailed = true;
            this.diagnostics.failure('reference.voice.query-after-create-failed', 'voice.enroll', error, 'VOICE_STATUS_QUERY_FAILED');
          }
          const voice = result ? rememberCreated(result.providerId) : registration.voice!;
          this.requireVoiceRecord(ownerId, voice);
          if (!this.defaultMaterialUse && !this.store.consents[ownerId]?.voice?.granted) {
            await this.revoke(ownerId, 'voice', routing);
            throw new AuthError('CONSENT_REVOKED', '声音同意已撤回，创建中的音色已进入删除流程');
          }
          voice.status = result?.status === 'OK' ? 'ready' : result?.status === 'UNDEPLOYED' ? 'failed' : 'pending';
          this.persist();
          return { success: true, data: { voiceId: voice.id, status: voice.status, model, ...(queryFailed ? { warning: '音色已创建，但部署状态查询未成功；已保存音色，请刷新状态，不要重复登记。' } : {}) } };
        }, profileId);
      }
      if (op === 'voice.binding' || op === 'voice.recover') {
        const voice = this.store.voices[this.string(input.voiceId, 'voiceId')];
        this.requireVoiceRecord(ownerId, voice);
        this.requireConsent(ownerId, 'voice');
        const binding = this.voiceBinding(voice, routing);
        if (op === 'voice.binding') return { success: true, data: binding };
        if (input.confirmed !== true) throw new AuthError('VOICE_BINDING_CONFIRMATION_REQUIRED', '必须先确认原供应商、业务空间和地域；尚未查询或恢复绑定。');
        if (!binding.missing) throw new AuthError('VOICE_BINDING_PRESENT', '历史绑定仍然可用，无需恢复；不会覆盖为当前配置。');
        if (!binding.canRecover || !binding.candidate) throw new AuthError('VOICE_BINDING_RECOVERY_UNAVAILABLE', binding.reason || '当前配置不支持安全恢复。');
        if (input.previousProfileId !== binding.previousProfileId || input.candidateProfileId !== binding.candidate.profileId) throw new AuthError('VOICE_BINDING_CHANGED', '音色绑定或当前配置已变更，请重新检查并确认。');
        const candidate = resolveProfile(routing, 'voice', binding.candidate.profileId)!;
        const originalProfileId = voice.profileId;
        const detail = await createReferenceProvider(candidate.profile, this.providerFetch).queryVoiceDetails(voice.providerId);
        this.requireConsent(ownerId, 'voice');
        this.requireVoiceRecord(ownerId, voice);
        if (voice.profileId !== originalProfileId) throw new AuthError('VOICE_BINDING_CHANGED', '查询期间音色绑定已变更，请刷新页面。');
        if (detail.targetModel !== voice.model) throw new AuthError('VOICE_TARGET_MODEL_MISMATCH', '供应商返回的目标模型与历史音色不一致，已保留原绑定；请核对原业务空间和模型。');
        // 只有查询成功且模型完全一致才落盘；不登记、不合成，不清理或重发历史 pending 请求。
        const originalStatus = voice.status;
        voice.profileId = candidate.id;
        voice.status = detail.status === 'OK' ? 'ready' : detail.status === 'DEPLOYING' ? 'pending' : 'failed';
        try { this.persist(); } catch (error) { voice.profileId = originalProfileId; voice.status = originalStatus; throw error; }
        this.diagnostics.write('info', 'reference.voice.binding-restored', { kind: 'voice.recover', targetId: voice.id, outcome: 'success' });
        return { success: true, data: { voiceId: voice.id, status: voice.status, model: voice.model } };
      }
      if (op === 'voice.status') {
        const voice = this.store.voices[this.string(input.voiceId, 'voiceId')];
        this.requireVoiceRecord(ownerId, voice);
        this.requireConsent(ownerId, 'voice');
        const routed = this.snapshotProvider('voice', routing, voice.profileId);
        if (!routed.provider.queryVoice) throw new AuthError('VOICE_STATUS_UNSUPPORTED', '所选适配器尚未支持音色状态查询，请升级该适配器；不要重复登记');
        // 只查询登记时绑定的供应商，不重建音色、不重新发送录样、不重试收费动作。
        const status = await routed.provider.queryVoice(voice.providerId);
        this.requireConsent(ownerId, 'voice');
        this.requireVoiceRecord(ownerId, voice);
        if (status !== 'OK' && status !== 'DEPLOYING' && status !== 'UNDEPLOYED') throw new AuthError('VOICE_STATUS_UNKNOWN', '供应商返回未知音色状态');
        voice.status = status === 'OK' ? 'ready' : status === 'DEPLOYING' ? 'pending' : 'failed';
        this.persist();
        this.diagnostics.write(voice.status === 'failed' ? 'warn' : 'info', 'reference.voice.status', { kind: 'voice.status', targetId: voice.id, reason: voice.status, outcome: voice.status === 'failed' ? 'failed' : 'success' });
        return { success: true, data: { voiceId: voice.id, status: voice.status, model: voice.model } };
      }
      if (op === 'voice.preview') {
        const voiceForBinding = this.store.voices[String(input.voiceId)];
        return await this.runOnce(ownerId, input, op, () => {
          this.requireConsent(ownerId, 'voice');
          this.string(input.voiceId, 'voiceId'); this.string(input.text, 'text', 5000);
          const voice = this.store.voices[String(input.voiceId)];
          this.requireReadyVoice(ownerId, voice);
          if (!this.mediaHost?.configured) throw new AuthError('MEDIA_HOST_NOT_CONFIGURED', 'media host is not configured');
          this.snapshotProvider('voice', routing, voice.profileId);
        }, async () => {
          const voice = this.store.voices[String(input.voiceId)];
          const routed = this.snapshotProvider('voice', routing, voice.profileId);
          const result = await routed.provider.previewVoice({ model: voice.model, providerId: voice.providerId, text: String(input.text).trim() });
          const content = result.audioDataUrl !== undefined ? this.dataUrl(result.audioDataUrl, 'audio', 'audio') : await this.downloadAsset(result.assetUrl, 'audio', routed.endpointOrigin);
          if (!this.defaultMaterialUse && !this.store.consents[ownerId]?.voice?.granted) throw new AuthError('CONSENT_REVOKED', 'voice consent revoked during download');
          this.requireReadyVoice(ownerId, voice);
          const assetUrl = this.mediaHost!.put(ownerId, 'voice', content);
          const asset = this.addAsset(ownerId, 'audio', assetUrl, voice.profileId);
          return { success: true, data: { assetId: asset.id, content: assetUrl } };
        }, this.bindingId(routing, 'voice', voiceForBinding?.profileId));
      }
      if (op === 'shot.audio') {
        const voiceForBinding = input.voiceId !== undefined ? this.store.voices[String(input.voiceId)] : undefined;
        return await this.runOnce(ownerId, input, op, () => {
          this.requireConsent(ownerId, 'voice');
          if (!this.mediaHost?.configured) throw new AuthError('MEDIA_HOST_NOT_CONFIGURED', 'media host is not configured');
          if (input.voiceId !== undefined || input.text !== undefined) {
            const voice = this.store.voices[this.string(input.voiceId, 'voiceId')];
            this.requireReadyVoice(ownerId, voice);
            this.string(input.text, 'text', 5000);
            this.snapshotProvider('voice', routing, voice.profileId);
          } else this.dataUrl(input.dataUrl, 'dataUrl', 'audio');
        }, async () => {
          let content: string;
          let profileId: string | undefined;
          if (input.voiceId !== undefined || input.text !== undefined) {
            const voice = this.store.voices[String(input.voiceId)];
            const routed = this.snapshotProvider('voice', routing, voice.profileId);
            const result = await routed.provider.previewVoice({ model: voice.model, providerId: voice.providerId, text: String(input.text).trim() });
            content = result.audioDataUrl !== undefined ? this.dataUrl(result.audioDataUrl, 'audio', 'audio') : await this.downloadAsset(result.assetUrl, 'audio', routed.endpointOrigin);
            profileId = voice.profileId;
            if (!this.defaultMaterialUse && !this.store.consents[ownerId]?.voice?.granted) throw new AuthError('CONSENT_REVOKED', 'voice consent revoked during synthesis');
            this.requireReadyVoice(ownerId, voice);
          } else content = this.dataUrl(input.dataUrl, 'dataUrl', 'audio');
          const url = this.mediaHost!.put(ownerId, 'voice', content);
          const asset = this.addAsset(ownerId, 'audio', url, profileId);
          return { success: true, data: { assetId: asset.id, content: url, synthesized: input.voiceId !== undefined || input.text !== undefined } };
        }, this.bindingId(routing, 'voice', voiceForBinding?.profileId));
      }
      if (op === 'shot.frame') {
        const profileId = this.bindingId(routing, 'frame', input.profileId);
        return await this.runOnce(ownerId, input, op, () => {
          this.requireConsent(ownerId, 'portrait');
          if (!this.mediaHost?.configured) throw new AuthError('MEDIA_HOST_NOT_CONFIGURED', 'media host is not configured');
          const routed = this.routedProvider('frame', routing, input.profileId);
          if (!routing && (!this.generateFrame || (!process.env.DASHSCOPE_API_KEY || !process.env.DASHSCOPE_BASE_URL) && this.generateFrame === generateReferenceFrame)) throw new ProviderNotConfiguredError();
          const maxImages = routing && resolveProfile(routing, 'frame', input.profileId)?.profile.protocol === 'reference-v1' ? 10 : MAX_REFERENCE_FRAME_IMAGES;
          if (!Array.isArray(input.imageDataUrls) || input.imageDataUrls.length < 1 || input.imageDataUrls.length > maxImages) throw new AuthError('INVALID_ASSET', '本镜参考图须为 1～' + maxImages + ' 张，请明确选择后重试');
          input.imageDataUrls.forEach(value => this.dataUrl(value, 'imageDataUrls', 'image'));
          this.string(input.prompt, 'prompt', 4000);
          if(input.aspectRatio!==undefined && input.aspectRatio!=='9:16' && input.aspectRatio!=='16:9')throw new AuthError('INVALID_REQUEST','aspectRatio is invalid');
          void routed;
        }, async () => {
          let generatedUrl: string;
          let endpointOrigin: string | undefined;
          if (routing) {
            const routed = this.routedProvider('frame', routing, input.profileId);
            const adapter = routed.provider as AdaptedReferenceProvider;
            if (!adapter.generateFrame) throw new ProviderNotConfiguredError();
            generatedUrl = await adapter.generateFrame({ imageDataUrls: input.imageDataUrls as string[], prompt: String(input.prompt).trim(), ...(input.aspectRatio ? {aspectRatio: input.aspectRatio as '9:16'|'16:9'} : {}) });
            endpointOrigin = routed.endpointOrigin;
          } else {
            generatedUrl = await this.generateFrame({ imageDataUrls: input.imageDataUrls as string[], prompt: String(input.prompt).trim(), ...(input.aspectRatio ? {aspectRatio: input.aspectRatio as '9:16'|'16:9'} : {}), apiKey: process.env.DASHSCOPE_API_KEY!, baseUrl: process.env.DASHSCOPE_BASE_URL!, ...(process.env.REFERENCE_FRAME_MODEL ? { model: process.env.REFERENCE_FRAME_MODEL } : {}) });
          }
          const content = await this.downloadAsset(generatedUrl, 'image', endpointOrigin);
          if (!this.defaultMaterialUse && !this.store.consents[ownerId]?.portrait?.granted) throw new AuthError('CONSENT_REVOKED', 'portrait consent revoked during generation');
          const url = this.mediaHost!.put(ownerId, 'portrait', content);
          const asset = this.addAsset(ownerId, 'frame', url, profileId);
          return { success: true, data: { assetId: asset.id, content: url } };
        }, profileId);
      }
      if (op === 'shot.submit') {
        const profileId = this.bindingId(routing, 'video', input.profileId);
        return await this.runOnce(ownerId, input, op, () => {
          this.requireConsent(ownerId, 'portrait'); this.requireConsent(ownerId, 'voice');
          const video = resolveProfile(routing, 'video', input.profileId);
          if (video?.profile.protocol === 'dashscope-happywan' && input.riskConfirmed !== true) throw new AuthError('REFERENCE_AUDIO_RISK_CONFIRMATION_REQUIRED', 'HappyWan reference audio risk must be confirmed');
          if(input.nativeAudio===true){
            if(!video)throw new AuthError('INVALID_REFERENCE_ROUTING','原生整片需要HappyWan配置');
            validateNativeSingleVideoProfile(video.profile);
            if(!Array.isArray(input.referenceImageDataUrls) || input.referenceImageDataUrls.length>49)throw new AuthError('INVALID_REQUEST','参考图数量无效');
            input.referenceImageDataUrls.forEach(value=>this.dataUrl(value,'referenceImageDataUrls','image'));
          }
          const references = validateReferenceVideoDataUrls(input.referenceVideoDataUrls);
          if (references.length && video?.profile.protocol !== 'dashscope-happywan') throw new AuthError('REFERENCE_VIDEO_UNSUPPORTED','当前视频协议未适配参考视频；请移除参考视频或选择已适配协议，不会自动换供应商。');
          if (input.prompt !== undefined && (typeof input.prompt !== 'string' || input.prompt.length > (input.nativeAudio===true?25000:10000))) throw new AuthError('INVALID_REQUEST','参考视频提示词无效');
          this.routedProvider('video', routing, input.profileId);
          const audio = this.store.assets[this.string(input.audioAssetId, 'audioAssetId')];
          const frame = this.store.assets[this.string(input.frameAssetId, 'frameAssetId')];
          if (!audio || audio.ownerId !== ownerId || audio.kind !== 'audio' || audio.status !== 'ready' || !audio.url || !frame || frame.ownerId !== ownerId || frame.kind !== 'frame' || frame.status !== 'ready' || !frame.url) throw new AuthError('ASSET_NOT_FOUND', 'audio or frame asset not found');
          if(input.nativeAudio===true){
            const capabilities = getReferenceVideoCapabilities(video?.profile.model, String(input.resolution || '480P'));
            if (!capabilities.resolutions.includes((input.resolution || '480P') as ReferenceResolution) || input.aspectRatio !== undefined && !capabilities.aspectRatios.includes(input.aspectRatio as ReferenceAspectRatio)) throw new AuthError('INVALID_REQUEST','当前模型不支持所选分辨率或画幅');
            if(typeof input.durationSec!=='number'||!Number.isInteger(input.durationSec)||input.durationSec!==-1 && (input.durationSec<2||input.durationSec>45))throw new AuthError('INVALID_REQUEST','整片时长必须为-1或2～45秒整数');
          } else {
          if(input.durationSec!==undefined && (typeof input.durationSec!=='number' || !Number.isFinite(input.durationSec) || input.durationSec<=0 || input.durationSec>= (video?.profile.protocol==='dashscope-wan-s2v'?20:45)))throw new AuthError('INVALID_REQUEST','durationSec exceeds video model limit');
          }
          if (input.nativeAudio !== true && (input.resolution !== undefined && input.resolution !== '480P' && input.resolution !== '720P' || input.aspectRatio !== undefined && input.aspectRatio !== '9:16' && input.aspectRatio !== '16:9')) throw new AuthError('INVALID_REQUEST', 'resolution or aspectRatio is invalid');
          if (video?.profile.protocol === 'dashscope-wan-s2v') validateReferenceS2VInputs({ imageUrl: this.providerInput(ownerId, frame.url), audioUrl: this.providerInput(ownerId, audio.url) });
        }, async () => {
          const routed = this.routedProvider('video', routing, input.profileId);
          const audio = this.store.assets[String(input.audioAssetId)]; const frame = this.store.assets[String(input.frameAssetId)];
          const result = await routed.provider.submitShot({ imageUrl: this.providerInput(ownerId, frame.url!), audioUrl: this.providerInput(ownerId, audio.url!), resolution: (input.resolution || '480P') as ReferenceResolution, riskConfirmed: input.riskConfirmed === true, nativeAudio:input.nativeAudio===true, referenceImageDataUrls:input.referenceImageDataUrls as string[]|undefined, ...(input.aspectRatio ? {aspectRatio: input.aspectRatio as ReferenceAspectRatio} : {}), ...(typeof input.durationSec==='number' ? {durationSec:input.durationSec} : {}), ...(input.referenceVideoDataUrls ? {referenceVideoDataUrls:input.referenceVideoDataUrls as string[]} : {}), ...(typeof input.prompt === 'string' ? {prompt:input.prompt} : {}) });
          const shot: Shot = { id: makeId('shot'), ownerId, audioAssetId: audio.id, frameAssetId: frame.id, providerTaskId: result.taskId, profileId: routed.profileId, status: 'submitted' };
          if (!this.defaultMaterialUse && (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted)) shot.status = 'revoked';
          this.store.shots[shot.id] = shot;
          if (shot.status === 'revoked') throw new AuthError('CONSENT_REVOKED', 'consent revoked during provider request');
          return { success: true, data: { shotId: shot.id, status: shot.status } };
        }, profileId);
      }
      if(op==='shot.recover'){
        this.requireConsent(ownerId,'portrait');this.requireConsent(ownerId,'voice');
        if(input.taskVerified!==true)throw new AuthError('RECOVERY_CONFIRMATION_REQUIRED','请先在供应商后台核对原任务属于本段、模型与输入一致');
        const sourceId=this.string(input.sourceRequestId,'sourceRequestId',160);
        const prior=this.store.idempotency[ownerId+':'+sourceId];
        if(!prior || prior.ownerId!==ownerId || prior.op!=='shot.submit')throw new AuthError('RECOVERY_SOURCE_MISSING','没有本账号原视频提交记录，不能接回任务');
        const submission=input.submission;
        if(!isRecord(submission) || submission.op!=='shot.submit')throw new AuthError('INVALID_REQUEST','原提交参数无效');
        const profileId=this.bindingId(routing,'video',submission.profileId);
        const fingerprint=crypto.createHash('sha256').update(JSON.stringify({op:'shot.submit',...submission,requestId:undefined,bindingId:profileId})).digest('hex');
        if(prior.fingerprint!==fingerprint)throw new AuthError('IDEMPOTENCY_CONFLICT','原请求参数或历史模型绑定不匹配，不能接回任务');
        if(prior.status==='done' && prior.response?.success)return clone(prior.response);
        if(prior.status!=='pending')throw new AuthError('RECOVERY_SOURCE_REJECTED','原请求已有失败回执，请核对后单独授权补做');
        const providerTaskId=this.string(input.providerTaskId,'providerTaskId',80);
        if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(providerTaskId))throw new AuthError('INVALID_REQUEST','请输入有效的供应商任务编号');
        const routed=this.routedProvider('video',routing,submission.profileId);
        if(!routed.profileId || routed.profileId!==profileId || !routed.provider.inspectShot)throw new AuthError('RECOVERY_UNSUPPORTED','原模型配置不支持任务核验，不会改用当前配置');
        for(const [id,kind] of [[submission.audioAssetId,'audio'],[submission.frameAssetId,'frame']]){const asset=this.store.assets[String(id)];if(!asset || asset.ownerId!==ownerId || asset.kind!==kind || asset.status!=='ready')throw new AuthError('ASSET_NOT_FOUND','原任务素材不存在或已撤回');}
        if(Object.values(this.store.shots).some(s=>s.providerTaskId===providerTaskId))throw new AuthError('RECOVERY_TASK_BOUND','该供应商任务已绑定，不能重复关联到其他片段或账号');
        const verified=await routed.provider.inspectShot(providerTaskId);
        if(verified.taskId!==providerTaskId || verified.status==='failed')throw new AuthError('RECOVERY_TASK_UNAVAILABLE','供应商未确认原任务可继续，请核对失败原因后另行授权');
        this.requireConsent(ownerId,'portrait');this.requireConsent(ownerId,'voice');
        const shot:Shot={id:makeId('shot'),ownerId,audioAssetId:String(submission.audioAssetId),frameAssetId:String(submission.frameAssetId),providerTaskId,profileId,status:'submitted'};
        this.store.shots[shot.id]=shot;
        const response:ReferenceResult={success:true,data:{shotId:shot.id,status:shot.status}};
        prior.status='done';prior.response=response;this.persist();
        return clone(response);
      }
      if (op === 'shot.poll') {
        const requestId = this.validateRequest(input, op)!;
        const key = `${ownerId}:${requestId}`;
        const prior = this.store.idempotency[key];
        if (prior?.status === 'pending') return this.fail('SUBMISSION_UNKNOWN', 'poll request is pending');
        const shot = this.store.shots[this.string(input.shotId, 'shotId')];
        if (!shot || shot.ownerId !== ownerId || shot.status === 'revoked') throw new AuthError('ASSET_NOT_FOUND', 'shot not found or revoked');
        const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({ op, ...input, requestId: undefined, bindingId: shot.profileId })).digest('hex');
        if (prior && (prior.op !== op || prior.fingerprint !== requestFingerprint)) throw new AuthError('IDEMPOTENCY_CONFLICT', 'requestId already used');
        this.requireConsent(ownerId, 'portrait'); this.requireConsent(ownerId, 'voice');
        const response = await this.pollShot(ownerId, shot, routing);
        this.store.idempotency[key] = { ownerId, op, fingerprint: requestFingerprint, status: 'done', response };
        this.persist();
        return response;
      }
      if (op === 'asset.get') {
        const asset = this.store.assets[this.string(input.assetId, 'assetId')];
        if (!asset || asset.ownerId !== ownerId || asset.status !== 'ready') throw new AuthError('ASSET_NOT_FOUND', '资产不存在');
        const content = asset.contentPath ? `data:${asset.mimeType || (asset.kind === 'video' ? 'video/mp4' : 'application/octet-stream')};base64,${fs.readFileSync(asset.contentPath).toString('base64')}` : asset.url;
        return { success: true, data: { assetId: asset.id, kind: asset.kind, content } };
      }
      return this.fail('UNKNOWN_OPERATION', '不支持的 op');
    } catch (error) {
      this.diagnostics.failure('reference.model.failed', referenceDiagnosticAction(input.op), error, error instanceof AuthError ? error.code : input.op === 'voice.status' ? 'VOICE_STATUS_QUERY_FAILED' : 'PROVIDER_ERROR');
      if (error instanceof ProviderNotConfiguredError) return this.fail('PROVIDER_NOT_CONFIGURED', '供应商或素材输入未配置，操作未提交');
      if (error instanceof AuthError) return this.fail(error.code, error.message);
      if (input.op === 'voice.recover') return this.fail('VOICE_BINDING_QUERY_FAILED', '无法用已确认的配置核验旧音色，原绑定未更改。请核对原账号、业务空间、地域和密钥后再显式检查；未重新登记或合成。');
      if (input.op === 'voice.status') return this.fail('VOICE_STATUS_QUERY_FAILED', '音色状态查询未成功，已保留原状态。请稍后刷新；自选网关须支持 voice.status，请勿重复登记');
      if (error instanceof ReferenceProviderResponseError) return this.fail('PROVIDER_ERROR', error.message+'；相同 requestId 不会自动重发', safeProviderFailure(error.providerFailure));
      return this.fail('PROVIDER_ERROR', '模型供应商操作未确认成功；相同 requestId 不会自动重发');
    }
  }

  private requireVoiceRecord(ownerId: string, voice: Voice | undefined): asserts voice is Voice {
    if (!voice || voice.ownerId !== ownerId || voice.status === 'deleted' || voice.status === 'deleting') throw new AuthError('ASSET_NOT_FOUND', '音色不存在或已撤回');
  }

  private requireReadyVoice(ownerId: string, voice: Voice | undefined): asserts voice is Voice {
    this.requireVoiceRecord(ownerId, voice);
    if (voice.status === 'pending') throw new AuthError('VOICE_NOT_READY', '音色仍在部署中，请刷新音色状态，不要重复登记');
    if (voice.status !== 'ready') throw new AuthError('VOICE_UNAVAILABLE', '音色部署失败或不可用，请检查供应商状态');
  }

  private async pollShot(ownerId: string, shot: Shot, routing?: ReferenceRouting): Promise<ReferenceResult> {
    const response = (): ReferenceResult => ({ success: true, data: { shotId: shot.id, status: shot.status, ...(shot.resultAssetId ? { assetId: shot.resultAssetId } : {}), ...(shot.errorCode ? { errorCode: shot.errorCode, message: shot.message } : {}) } });
    if (shot.status === 'failed' || shot.status === 'revoked') return response();
    const saved = shot.resultAssetId ? this.store.assets[shot.resultAssetId] : undefined;
    if (shot.status === 'succeeded' && saved?.ownerId === ownerId && saved.kind === 'video' && saved.status === 'ready' && (saved.url || saved.contentPath && fs.existsSync(saved.contentPath))) return response();
    // 云端完成不等于本地成片就绪；兼容旧版提前写入成功却没有文件的记录。
    if (shot.status === 'succeeded') { shot.status = 'submitted'; this.persist(); }
    const routed = this.snapshotProvider('video', routing, shot.profileId);
    const result = await routed.provider.pollShot(shot.providerTaskId);
    if (!this.defaultMaterialUse && (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted)) {
      shot.status = 'revoked'; this.persist();
      return this.fail('CONSENT_REVOKED', 'consent revoked');
    }
    if (result.status === 'succeeded') {
      if (!result.assetUrl) throw new AuthError('INVALID_ASSET', '任务已完成但未返回结果地址，请刷新原任务，不要重新生成');
      const downloaded = await this.downloadAsset(result.assetUrl, 'video', routed.endpointOrigin);
      if (!this.defaultMaterialUse && (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted)) {
        shot.status = 'revoked'; this.persist();
        return this.fail('CONSENT_REVOKED', 'consent revoked during download');
      }
      const asset = this.savePrivateContent(ownerId, 'video', downloaded, shot.profileId);
      shot.resultAssetId = asset.id;
      shot.status = 'succeeded';
    } else if (result.status === 'failed') {
      shot.status = 'failed';
      shot.errorCode = result.errorCode; shot.message = result.message;
      this.diagnostics.write('error', 'reference.task.failed', { kind: 'shot.poll', outcome: 'failed', errorCode: result.errorCode || 'PROVIDER_TASK_FAILED' });
    } else shot.status = 'submitted';
    this.persist();
    return response();
  }

  private async downloadAsset(url: string, kind: 'image' | 'audio' | 'video', endpointOrigin?: string): Promise<string> {
    if (!isProviderAssetUrl(url) && !endpointOrigin) throw new AuthError('INVALID_ASSET', '供应商资产 URL 必须来自受信任的 Alibaba OSS 结果域名');
    return this.downloadAssetHelper(url, kind, { fetch: this.providerFetch, ...(endpointOrigin ? { allowedOrigins: [endpointOrigin] } : {}) });
  }



  private voiceDeletionPending(ownerId: string): boolean {
    return Object.values(this.store.voices).some(voice => voice.ownerId === ownerId && voice.status === 'deleting');
  }

  private async revoke(ownerId: string, scope: Scope, routing?: ReferenceRouting): Promise<boolean> {
    // 先保存删除意图，进程中断或旧配置缺失时也不能把云端删除伪装成已完成。
    const voices = scope === 'voice' ? Object.values(this.store.voices).filter(voice => voice.ownerId === ownerId && voice.status !== 'deleted') : [];
    for (const voice of voices) voice.status = 'deleting';
    this.persist();
    this.mediaHost?.revoke(ownerId, scope);
    for (const asset of Object.values(this.store.assets)) {
      if (asset.ownerId === ownerId && ((scope === 'portrait' && asset.kind === 'frame') || (scope === 'voice' && asset.kind === 'audio'))) {
        asset.status = 'deleted';
        if (asset.contentPath) fs.rmSync(asset.contentPath, { force: true });
      }
    }
    for (const shot of Object.values(this.store.shots)) if (shot.ownerId === ownerId) shot.status = 'revoked';
    this.persist();
    let deletionPending = false;
    for (const voice of voices) {
      try {
        await this.snapshotProvider('voice', routing, voice.profileId).provider.deleteVoice(voice.providerId);
        voice.status = 'deleted';
        this.persist();
      } catch (error) {
        deletionPending = true;
        this.diagnostics.failure('reference.voice.delete-pending', 'consent.set', error, 'VOICE_DELETION_PENDING');
      }
    }
    return deletionPending;
  }

  private fail(code: string, message: string, providerFailure?: ReferenceProviderFailure): ReferenceResult { return { success: false, error: { code, message, ...(providerFailure?{providerFailure}:{}) } }; }
}
