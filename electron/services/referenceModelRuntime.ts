import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AuthError } from './authError';
import { createReferenceDiagnostics, referenceDiagnosticAction, type ReferenceDiagnosticOptions } from './referenceDiagnostics';
import { downloadReferenceAsset, generateReferenceFrame } from './referenceFrame';
import type { ReferenceRole, ReferenceRouting, ReferenceProtocol, ResolvedReferenceModel } from './referenceProviderTypes';
import { createReferenceProvider, isAllowedReferenceEndpoint, type AdaptedReferenceProvider } from './referenceProviderAdapter';
import { validateReferenceRouting } from './referenceProviderRouting';

export type ReferenceOp =
  | 'capabilities' | 'consent.get' | 'consent.set' | 'voice.enroll' | 'voice.status' | 'voice.preview'
  | 'shot.audio' | 'shot.frame' | 'shot.submit' | 'shot.poll' | 'asset.get';
type Scope = 'portrait' | 'voice';
type ProviderName = 'cosyvoice' | 'wan';
type AssetKind = 'audio' | 'frame' | 'video';

export interface ReferenceProvider {
  readonly name: ProviderName;
  readonly configured: boolean;
  enrollVoice(input: { model: string; audioUrl: string; prefix: string }): Promise<{ providerId: string; status: 'OK' | 'DEPLOYING' | 'UNDEPLOYED' }>;
  queryVoice?(providerId: string): Promise<'OK' | 'DEPLOYING' | 'UNDEPLOYED'>;
  deleteVoice(providerId: string): Promise<void>;
  previewVoice(input: { model: string; providerId: string; text: string }): Promise<{ assetUrl: string }>;
  submitShot(input: { imageUrl: string; audioUrl: string; resolution: '480P' | '720P'; riskConfirmed?: boolean }): Promise<{ taskId: string }>;
  pollShot(taskId: string): Promise<{ status: 'pending' | 'succeeded' | 'failed'; assetUrl?: string }>;
}

interface MediaHost {
  readonly configured: boolean;
  put(ownerId: string, scope: Scope, dataUrl: string): string;
  resolve?(ownerId: string, location: string): string;
  revoke(ownerId: string, scope: Scope): void;
}

export type ReferenceResult =
  | { success: true; data: Record<string, unknown> }
  | { success: false; error: { code: string; message: string } };

interface Consent { granted: boolean; noticeVersion: string; purpose: string; updatedAt: string; }
interface Asset { id: string; ownerId: string; kind: AssetKind; url?: string; contentPath?: string; mimeType?: string; profileId?: string; status: 'ready' | 'deleted'; }
interface Voice { id: string; ownerId: string; providerId: string; model: string; profileId?: string; status: 'pending' | 'ready' | 'failed' | 'deleting' | 'deleted'; }
interface Shot { id: string; ownerId: string; audioAssetId: string; frameAssetId: string; providerTaskId: string; profileId?: string; status: 'submitted' | 'succeeded' | 'failed' | 'revoked'; resultAssetId?: string; }
interface IdempotencyEntry { ownerId: string; op: ReferenceOp; fingerprint: string; status: 'pending' | 'done'; response?: ReferenceResult; }
interface Store { version: 1; consents: Record<string, Partial<Record<Scope, Consent>>>; assets: Record<string, Asset>; voices: Record<string, Voice>; shots: Record<string, Shot>; idempotency: Record<string, IdempotencyEntry>; }

export interface ReferenceCloudOptions extends ReferenceDiagnosticOptions {
  dataDirectory: string;
  mediaHost?: MediaHost;
  providers?: ReferenceProvider[];
  maxInlineBytes?: number;
  generateFrame?: typeof generateReferenceFrame;
  downloadAsset?: typeof downloadReferenceAsset;
  providerFetch?: typeof fetch;
}

class ProviderNotConfiguredError extends Error {}
const OPS = new Set<ReferenceOp>(['capabilities', 'consent.get', 'consent.set', 'voice.enroll', 'voice.status', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit', 'shot.poll', 'asset.get']);
const COST_OPS = new Set<ReferenceOp>(['voice.enroll', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit']);
const MUTATING_OPS = new Set<ReferenceOp>(['consent.set', 'voice.enroll', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit']);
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

  async enrollVoice(input: { model: string; audioUrl: string; prefix: string }) {
    if (this.name !== 'cosyvoice') throw new Error('unsupported-provider-operation');
    const response = await this.request('/api/v1/services/audio/tts/customization', 'POST', {
      model: 'voice-enrollment',
      input: { action: 'create_voice', target_model: input.model, audio: input.audioUrl, prefix: input.prefix },
    });
    const providerId = response.output?.voice_id;
    if (typeof providerId !== 'string' || !providerId) throw new Error('provider-missing-voice-id');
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
    const response = await this.request('/api/v1/services/audio/tts/SpeechSynthesizer', 'POST', {
      model: input.model,
      input: { text: input.text, voice: input.providerId, format: 'wav', sample_rate: 24000 },
    });
    const assetUrl = response.output?.audio?.url;
    if (!isProviderAssetUrl(assetUrl)) throw new Error('provider-missing-audio-url');
    return { assetUrl };
  }

  async submitShot(input: { imageUrl: string; audioUrl: string; resolution: '480P' | '720P' }) {
    if (this.name !== 'wan') throw new Error('unsupported-provider-operation');
    const response = await this.request(
      '/api/v1/services/aigc/image2video/video-synthesis',
      'POST',
      { model: this.model, input: { image_url: input.imageUrl, audio_url: input.audioUrl }, parameters: { resolution: input.resolution } },
      { 'X-DashScope-Async': 'enable' },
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
    const kind = expected === 'image' ? 'image\\/(png|jpeg|webp)' : 'audio\\/(wav|mpeg|mp4)';
    if (!new RegExp(`^data:${kind};base64,[A-Za-z0-9+/=]+$`, 'i').test(result) || Buffer.byteLength(result) > this.maxInlineBytes) {
      throw new AuthError('INVALID_ASSET', `${field} 必须是限额内的 ${expected} data URL`);
    }
    return result;
  }

  private requireConsent(ownerId: string, scope: Scope): void {
    if (!this.store.consents[ownerId]?.[scope]?.granted) throw new AuthError('CONSENT_REQUIRED', `缺少 ${scope} 同意`);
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
    const response = await action();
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

  async execute(ownerId: string, input: Record<string, unknown>, routingInput?: unknown): Promise<ReferenceResult> {
    try {
      const op = this.string(input.op, 'op', 40) as ReferenceOp;
      if (!OPS.has(op)) return this.fail('UNKNOWN_OPERATION', '不支持的 op');
      let routing: ReferenceRouting | undefined;
      try { routing = routingInput === undefined ? undefined : validateReferenceRouting(routingInput); }
      catch { throw new AuthError('INVALID_REFERENCE_ROUTING', 'reference routing is invalid'); }
      this.validateRequest(input, op);
      if (op === 'capabilities') {
        const voice = routing ? resolveProfile(routing, 'voice') : undefined;
        const frame = routing ? resolveProfile(routing, 'frame') : undefined;
        const video = routing ? resolveProfile(routing, 'video') : undefined;
        return { success: true, data: {
          routingVersion: 1,
          videoRiskRequired: video?.profile.protocol === 'dashscope-happywan',
          providers: routing ? { cosyvoice: Boolean(voice), wan: Boolean(video) } : { cosyvoice: this.providers.get('cosyvoice')?.configured === true, wan: this.providers.get('wan')?.configured === true },
          mediaHost: this.mediaHost?.configured === true,
          frameGeneration: routing ? Boolean(frame) : Boolean(process.env.DASHSCOPE_API_KEY && process.env.DASHSCOPE_BASE_URL),
          models: routing ? { voice: voice?.profile.model || '', frame: frame?.profile.model || '', video: video?.profile.model || '' } : { voice: process.env.COSYVOICE_MODEL || 'cosyvoice-v3.5-plus', frame: process.env.REFERENCE_FRAME_MODEL || 'qwen-image-2.0-pro', video: process.env.WAN_MODEL || 'wan2.2-s2v' },
          warnings: video?.profile.protocol === 'dashscope-happywan' ? ['HappyWan reference_audio only preserves voice style; it does not guarantee the original transcript audio track or strict S2V. Confirm this risk before submission.'] : [],
          supportedOps: [...OPS],
        } };
      }
      if (op === 'consent.get') return { success: true, data: { portrait: this.store.consents[ownerId]?.portrait || { granted: false }, voice: this.store.consents[ownerId]?.voice || { granted: false } } };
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
          if (!consent.granted) await this.revoke(ownerId, scope, routing);
          return { success: true, data: { scope, consent } };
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
          const result = await routed.provider.enrollVoice({ model, audioUrl: this.providerInput(ownerId, audioUrl), prefix });
          if (!this.store.consents[ownerId]?.voice?.granted) { await routed.provider.deleteVoice(result.providerId); throw new AuthError('CONSENT_REVOKED', 'voice consent revoked during provider request'); }
          if (result.status === 'UNDEPLOYED') throw new AuthError('VOICE_UNAVAILABLE', 'voice is unavailable');
          const voice: Voice = { id: makeId('voice'), ownerId, providerId: result.providerId, model, profileId: routed.profileId, status: result.status === 'OK' ? 'ready' : 'pending' };
          this.store.voices[voice.id] = voice;
          return { success: true, data: { voiceId: voice.id, status: voice.status, model } };
        }, profileId);
      }
      if (op === 'voice.status') {
        const voice = this.store.voices[this.string(input.voiceId, 'voiceId')];
        if (!voice || voice.ownerId !== ownerId || voice.status === 'deleted' || voice.status === 'deleting') throw new AuthError('ASSET_NOT_FOUND', '音色不存在');
        this.requireConsent(ownerId, 'voice');
        const routed = this.snapshotProvider('voice', routing, voice.profileId);
        if (!routed.provider.queryVoice) throw new AuthError('VOICE_STATUS_UNSUPPORTED', '所选适配器尚未支持音色状态查询，请升级该适配器；不要重复登记');
        // 只查询登记时绑定的供应商，不重建音色、不重新发送录样、不重试收费动作。
        const status = await routed.provider.queryVoice(voice.providerId);
        this.requireConsent(ownerId, 'voice');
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
        }, async () => {
          const voice = this.store.voices[String(input.voiceId)];
          const routed = this.snapshotProvider('voice', routing, voice.profileId);
          const result = await routed.provider.previewVoice({ model: voice.model, providerId: voice.providerId, text: String(input.text).trim() });
          const content = await this.downloadAsset(result.assetUrl, 'audio', routed.endpointOrigin);
          if (!this.store.consents[ownerId]?.voice?.granted) throw new AuthError('CONSENT_REVOKED', 'voice consent revoked during download');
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
            content = await this.downloadAsset(result.assetUrl, 'audio', routed.endpointOrigin);
            profileId = voice.profileId;
            if (!this.store.consents[ownerId]?.voice?.granted) throw new AuthError('CONSENT_REVOKED', 'voice consent revoked during synthesis');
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
          if (!Array.isArray(input.imageDataUrls) || input.imageDataUrls.length < 1 || input.imageDataUrls.length > 10) throw new AuthError('INVALID_ASSET', 'imageDataUrls count is invalid');
          input.imageDataUrls.forEach(value => this.dataUrl(value, 'imageDataUrls', 'image'));
          this.string(input.prompt, 'prompt', 4000);
          void routed;
        }, async () => {
          let generatedUrl: string;
          let endpointOrigin: string | undefined;
          if (routing) {
            const routed = this.routedProvider('frame', routing, input.profileId);
            const adapter = routed.provider as AdaptedReferenceProvider;
            if (!adapter.generateFrame) throw new ProviderNotConfiguredError();
            generatedUrl = await adapter.generateFrame({ imageDataUrls: input.imageDataUrls as string[], prompt: String(input.prompt).trim() });
            endpointOrigin = routed.endpointOrigin;
          } else {
            generatedUrl = await this.generateFrame({ imageDataUrls: input.imageDataUrls as string[], prompt: String(input.prompt).trim(), apiKey: process.env.DASHSCOPE_API_KEY!, baseUrl: process.env.DASHSCOPE_BASE_URL!, ...(process.env.REFERENCE_FRAME_MODEL ? { model: process.env.REFERENCE_FRAME_MODEL } : {}) });
          }
          const content = await this.downloadAsset(generatedUrl, 'image', endpointOrigin);
          if (!this.store.consents[ownerId]?.portrait?.granted) throw new AuthError('CONSENT_REVOKED', 'portrait consent revoked during generation');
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
          this.routedProvider('video', routing, input.profileId);
          const audio = this.store.assets[this.string(input.audioAssetId, 'audioAssetId')];
          const frame = this.store.assets[this.string(input.frameAssetId, 'frameAssetId')];
          if (!audio || audio.ownerId !== ownerId || audio.kind !== 'audio' || audio.status !== 'ready' || !audio.url || !frame || frame.ownerId !== ownerId || frame.kind !== 'frame' || frame.status !== 'ready' || !frame.url) throw new AuthError('ASSET_NOT_FOUND', 'audio or frame asset not found');
          if (input.resolution !== undefined && input.resolution !== '480P' && input.resolution !== '720P') throw new AuthError('INVALID_REQUEST', 'resolution is invalid');
        }, async () => {
          const routed = this.routedProvider('video', routing, input.profileId);
          const audio = this.store.assets[String(input.audioAssetId)]; const frame = this.store.assets[String(input.frameAssetId)];
          const result = await routed.provider.submitShot({ imageUrl: this.providerInput(ownerId, frame.url!), audioUrl: this.providerInput(ownerId, audio.url!), resolution: input.resolution === '720P' ? '720P' : '480P', riskConfirmed: input.riskConfirmed === true });
          const shot: Shot = { id: makeId('shot'), ownerId, audioAssetId: audio.id, frameAssetId: frame.id, providerTaskId: result.taskId, profileId: routed.profileId, status: 'submitted' };
          if (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted) shot.status = 'revoked';
          this.store.shots[shot.id] = shot;
          if (shot.status === 'revoked') throw new AuthError('CONSENT_REVOKED', 'consent revoked during provider request');
          return { success: true, data: { shotId: shot.id, status: shot.status } };
        }, profileId);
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
      if (input.op === 'voice.status') return this.fail('VOICE_STATUS_QUERY_FAILED', '音色状态查询未成功，已保留原状态。请稍后刷新；自选网关须支持 voice.status，请勿重复登记');
      return this.fail('PROVIDER_ERROR', '模型供应商操作未确认成功；相同 requestId 不会自动重发');
    }
  }

  private requireReadyVoice(ownerId: string, voice: Voice | undefined): asserts voice is Voice {
    if (!voice || voice.ownerId !== ownerId || voice.status === 'deleted' || voice.status === 'deleting') throw new AuthError('ASSET_NOT_FOUND', '音色不存在');
    if (voice.status === 'pending') throw new AuthError('VOICE_NOT_READY', '音色仍在部署中，请刷新音色状态，不要重复登记');
    if (voice.status !== 'ready') throw new AuthError('VOICE_UNAVAILABLE', '音色部署失败或不可用，请检查供应商状态');
  }

  private async pollShot(ownerId: string, shot: Shot, routing?: ReferenceRouting): Promise<ReferenceResult> {
    if (shot.status !== 'submitted') return { success: true, data: { shotId: shot.id, status: shot.status, ...(shot.resultAssetId ? { assetId: shot.resultAssetId } : {}) } };
    const routed = this.snapshotProvider('video', routing, shot.profileId);
    const result = await routed.provider.pollShot(shot.providerTaskId);
    if (result.status === 'failed') this.diagnostics.write('error', 'reference.task.failed', { kind: 'shot.poll', outcome: 'failed', errorCode: 'PROVIDER_TASK_FAILED' });
    if (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted) {
      shot.status = 'revoked';
      return this.fail('CONSENT_REVOKED', 'consent revoked');
    }
    shot.status = result.status === 'succeeded' ? 'succeeded' : result.status === 'failed' ? 'failed' : 'submitted';
    if (result.status === 'succeeded' && result.assetUrl) {
      const downloaded = await this.downloadAsset(result.assetUrl, 'video', routed.endpointOrigin);
      if (!this.store.consents[ownerId]?.portrait?.granted || !this.store.consents[ownerId]?.voice?.granted) {
        shot.status = 'revoked';
        return this.fail('CONSENT_REVOKED', 'consent revoked during download');
      }
      const asset = this.savePrivateContent(ownerId, 'video', downloaded, shot.profileId);
      shot.resultAssetId = asset.id;
    }
    this.persist();
    return { success: true, data: { shotId: shot.id, status: shot.status, ...(shot.resultAssetId ? { assetId: shot.resultAssetId } : {}) } };
  }

  private async downloadAsset(url: string, kind: 'image' | 'audio' | 'video', endpointOrigin?: string): Promise<string> {
    if (!isProviderAssetUrl(url) && !endpointOrigin) throw new AuthError('INVALID_ASSET', '供应商资产 URL 必须来自受信任的 Alibaba OSS 结果域名');
    return this.downloadAssetHelper(url, kind, { fetch: this.providerFetch, ...(endpointOrigin ? { allowedOrigins: [endpointOrigin] } : {}) });
  }



  private async revoke(ownerId: string, scope: Scope, routing?: ReferenceRouting): Promise<void> {
    this.mediaHost?.revoke(ownerId, scope);
    for (const asset of Object.values(this.store.assets)) {
      if (asset.ownerId === ownerId && ((scope === 'portrait' && asset.kind === 'frame') || (scope === 'voice' && asset.kind === 'audio'))) {
        asset.status = 'deleted';
        if (asset.contentPath) fs.rmSync(asset.contentPath, { force: true });
      }
    }
    for (const shot of Object.values(this.store.shots)) if (shot.ownerId === ownerId) shot.status = 'revoked';
    this.persist();
    if (scope === 'voice') {
      for (const voice of Object.values(this.store.voices)) {
        if (voice.ownerId !== ownerId || voice.status !== 'deleting') continue;
        try { await this.snapshotProvider('voice', routing, voice.profileId).provider.deleteVoice(voice.providerId); voice.status = 'deleted'; }
        catch { /* Keep deleting so the server never claims remote deletion succeeded. */ }
      }
      this.persist();
    }
  }

  private fail(code: string, message: string): ReferenceResult { return { success: false, error: { code, message } }; }
}
