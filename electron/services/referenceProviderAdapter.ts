import net from 'node:net';
import type { ReferenceProvider } from './referenceModelRuntime';
import type { ReferenceProtocol, ResolvedReferenceModel } from './referenceProviderTypes';

export type ReferenceProviderProfile = ResolvedReferenceModel;
type FetchLike = typeof fetch;

export interface AdaptedReferenceProvider extends ReferenceProvider {
  readonly profile: ReferenceProviderProfile;
  readonly profileId?: string;
  readonly protocol: ReferenceProtocol;
  readonly endpointOrigin: string;
  generateFrame?(input: { imageDataUrls: string[]; prompt: string }): Promise<string>;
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
    const value: unknown = await response.json().catch(() => ({}));
    if (!response.ok || !value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`provider-http-${response.status}`);
    return value as Record<string, unknown>;
  }

  private async gateway(op: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.request('/reference-video', { op, model: this.profile.model, input });
    if (response.success !== true) throw new Error('reference-gateway-rejected');
    return response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? response.data as Record<string, unknown> : {};
  }

  async enrollVoice(input: { model: string; audioUrl: string; prefix: string }) {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('voice.enroll', { audioUrl: input.audioUrl, prefix: input.prefix });
      return { providerId: text(data.voiceId ?? data.providerId, 'voice-id'), status: voiceStatus(data.status, true) };
    }
    if (this.profile.protocol !== 'dashscope-cosyvoice') throw new Error('unsupported-provider-operation');
    const response = await this.request('/api/v1/services/audio/tts/customization', {
      model: 'voice-enrollment', input: { action: 'create_voice', target_model: input.model, audio: input.audioUrl, prefix: input.prefix },
    });
    const providerId = text(outputOf(response).voice_id, 'voice-id');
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
    const response = await this.request('/api/v1/services/audio/tts/SpeechSynthesizer', { model: input.model, input: { text: input.text, voice: input.providerId, format: 'wav', sample_rate: 24000 } });
    const assetUrl = outputOf(response).audio && typeof outputOf(response).audio === 'object' ? (outputOf(response).audio as Record<string, unknown>).url : undefined;
    if (!approvedDashScopeAsset(assetUrl)) throw new Error('provider-missing-audio-url');
    return { assetUrl };
  }

  async generateFrame(input: { imageDataUrls: string[]; prompt: string }): Promise<string> {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('shot.frame', { imageDataUrls: input.imageDataUrls, prompt: input.prompt });
      return text(data.contentURL ?? data.assetUrl, 'frame-url');
    }
    if (this.profile.protocol !== 'dashscope-image') throw new Error('unsupported-provider-operation');
    const { generateReferenceFrame } = await import('./referenceFrame');
    return generateReferenceFrame({ imageDataUrls: input.imageDataUrls, prompt: input.prompt, apiKey: this.profile.apiKey, baseUrl: this.profile.endpoint, model: this.profile.model }, { fetch: this.fetchImpl });
  }

  async submitShot(input: { imageUrl: string; audioUrl: string; resolution: '480P' | '720P'; riskConfirmed?: boolean }) {
    if (this.profile.protocol === 'reference-v1') {
      const data = await this.gateway('shot.submit', { imageUrl: input.imageUrl, audioUrl: input.audioUrl, resolution: input.resolution });
      return { taskId: text(data.taskId, 'task-id') };
    }
    if (this.profile.protocol === 'dashscope-happywan') {
      if (input.riskConfirmed !== true) throw new Error('reference-audio-risk-confirmation-required');
      const response = await this.request('/api/v1/services/aigc/video-generation/video-synthesis', {
        model: this.profile.model,
        input: { media: [{ type: 'reference_image', url: input.imageUrl }, { type: 'reference_audio', url: input.audioUrl }] },
        parameters: { reference_task_type: 'reference', audio: true, resolution: input.resolution },
      }, { 'X-DashScope-Async': 'enable' });
      return { taskId: text(outputOf(response).task_id, 'task-id') };
    }
    if (this.profile.protocol !== 'dashscope-wan-s2v') throw new Error('unsupported-provider-operation');
    const response = await this.request('/api/v1/services/aigc/image2video/video-synthesis', {
      model: this.profile.model, input: { image_url: input.imageUrl, audio_url: input.audioUrl }, parameters: { resolution: input.resolution },
    }, { 'X-DashScope-Async': 'enable' });
    return { taskId: text(outputOf(response).task_id, 'task-id') };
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
    if (output.task_status === 'FAILED' || output.task_status === 'CANCELED') return { status: 'failed' as const };
    if (output.task_status === 'PENDING' || output.task_status === 'RUNNING') return { status: 'pending' as const };
    throw new Error('provider-unknown-task-status');
  }
}
