import { Buffer } from 'node:buffer';

export type ReferenceFrameRequest = {
  imageDataUrls: string[];
  prompt: string;
  apiKey: string;
  baseUrl: string;
  model?: string;
  aspectRatio?: '9:16' | '16:9';
};

type FetchLike = typeof fetch;
type RequestOptions = { fetch?: FetchLike; timeoutMs?: number; allowedOrigins?: string[] };
type AssetKind = 'image' | 'audio' | 'video';

const DEFAULT_MODEL = 'qwen-image-2.0-pro';
const GENERATION_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
export const MAX_REFERENCE_FRAME_IMAGES = 3;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 50 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_ASSET_BYTES: Record<AssetKind, number> = {
  image: 10 * 1024 * 1024,
  audio: 50 * 1024 * 1024,
  video: 200 * 1024 * 1024,
};
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/tiff', 'image/gif']);
const ASSET_TYPES: Record<AssetKind, Set<string>> = {
  image: IMAGE_TYPES,
  audio: new Set(['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/webm']),
  video: new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v']),
};

function requireText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(name + ' is invalid');
  return value.trim();
}

function parseHttpsUrl(value: string, name: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(name + ' is invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error(name + ' must be a trusted HTTPS URL');
  return url;
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  const parts = host.split('.').map(Number);
  const privateIpv4 = parts.length === 4 && parts.every(Number.isInteger) && (
    parts[0] === 10 || parts[0] === 127 || (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168)
  );
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || privateIpv4;
}

function isAllowedOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !isPrivateHost(url.hostname);
  } catch { return false; }
}

function parseResultAssetUrl(value: string, allowedOrigins: string[] = []): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('asset URL is invalid'); }
  const originAllowed = allowedOrigins.some(origin => {
    try { return new URL(origin).origin === url.origin; } catch { return false; }
  });
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (!isTrustedAssetHost(url.hostname) && !originAllowed)) {
    throw new Error('asset URL is not an approved configured origin or Alibaba Cloud OSS result host');
  }
  return url;
}

function isTrustedDashScopeHost(hostname: string): boolean {
  return hostname === 'dashscope.aliyuncs.com' || hostname === 'dashscope-intl.aliyuncs.com' ||
    /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(hostname);
}

function dataUrlBytes(value: string, maxBytes: number): { mime: string; bytes: Buffer } {
  const match = /^data:([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(value);
  if (!match) throw new Error('imageDataUrls must contain valid base64 data URLs');
  const mime = match[1].toLowerCase();
  const encoded = match[2];
  if (!encoded || encoded.length % 4 === 1) throw new Error('imageDataUrls contains invalid base64');
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw new Error('image exceeds the size limit');
  return { mime, bytes };
}

function endpoint(baseUrl: string): string {
  const base = parseHttpsUrl(baseUrl, 'baseUrl');
  if (isPrivateHost(base.hostname)) throw new Error('baseUrl is not a public HTTPS host');
  const path = base.pathname.replace(/\/+$/, '');
  return path.endsWith('/api/v1') ? base.origin + path + GENERATION_PATH.slice('/api/v1'.length) : base.origin + path + GENERATION_PATH;
}

async function withTimeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs >  fiveMinutes) throw new Error('timeoutMs is invalid');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await operation(controller.signal); } catch (error) { if (controller.signal.aborted) throw new Error('request timed out'); throw error; } finally { clearTimeout(timer); }
}
const fiveMinutes = 5 * 60 * 1000;

function jsonContentImage(value: unknown): string {
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== 'object') throw new Error('unknown image generation response');
  const image = (value[0] as { image?: unknown }).image;
  if (typeof image !== 'string' || !/^https:\/\//i.test(image)) throw new Error('unknown image generation response');
  return image;
}

export async function generateReferenceFrame(request: ReferenceFrameRequest, options: RequestOptions = {}): Promise<string> {
  if (!request || !Array.isArray(request.imageDataUrls) || request.imageDataUrls.length < 1 || request.imageDataUrls.length > MAX_REFERENCE_FRAME_IMAGES) throw new Error('imageDataUrls count is invalid');
  const prompt = requireText(request.prompt, 'prompt', 4_000);
  const apiKey = requireText(request.apiKey, 'apiKey', 4_096);
  const model = request.model === undefined ? DEFAULT_MODEL : requireText(request.model, 'model', 200);
  const images = request.imageDataUrls.map((value) => dataUrlBytes(value, MAX_IMAGE_BYTES));
  if (images.some((item) => !IMAGE_TYPES.has(item.mime))) throw new Error('imageDataUrls contains an unsupported image type');
  if(request.aspectRatio!==undefined && request.aspectRatio!=='9:16' && request.aspectRatio!=='16:9')throw new Error('aspectRatio is invalid');
  const body = {
    model,
    ...(request.aspectRatio ? {parameters:{size:request.aspectRatio==='9:16'?'720*1280':'1280*720'}} : {}),
    input: { messages: [{ role: 'user', content: [...request.imageDataUrls.map((image) => ({ image })), { text: prompt }] }] },
  };
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_REQUEST_BYTES) throw new Error('request exceeds the size limit');
  const fetchImpl = options.fetch ?? fetch;
  const response = await withTimeout((signal) => fetchImpl(endpoint(request.baseUrl), {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error('DashScope image generation failed');
  const output = payload && typeof payload === 'object' ? (payload as { output?: unknown }).output : undefined;
  const choices = output && typeof output === 'object' ? (output as { choices?: unknown }).choices : undefined;
  const message = Array.isArray(choices) && choices.length === 1 && choices[0] && typeof choices[0] === 'object' ? (choices[0] as { message?: unknown }).message : undefined;
  const content = message && typeof message === 'object' ? (message as { content?: unknown }).content : undefined;
  return jsonContentImage(content);
}

function isTrustedAssetHost(hostname: string): boolean {
  return /^dashscope-[a-z0-9-]+\.oss-accelerate\.aliyuncs\.com$/.test(hostname) ||
    /^dashscope-[a-z0-9-]+\.oss-cn-[a-z0-9-]+\.aliyuncs\.com$/.test(hostname) ||
    /^dashscope-result-[a-z0-9-]+\.oss-cn-[a-z0-9-]+\.aliyuncs\.com$/.test(hostname);
}

export async function downloadReferenceAsset(urlValue: string, kind: AssetKind, options: RequestOptions = {}): Promise<string> {
  if (!['image', 'audio', 'video'].includes(kind)) throw new Error('asset kind is invalid');
  const origins = (options.allowedOrigins || []).filter(isAllowedOrigin);
  const url = parseResultAssetUrl(urlValue, origins);
  const fetchImpl = options.fetch ?? fetch;
  const response = await withTimeout((signal) => fetchImpl(url, { method: 'GET', redirect: 'error', signal }), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!response.ok || !response.body) throw new Error('asset download failed');
  const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].toLowerCase();
  if (!ASSET_TYPES[kind].has(contentType)) throw new Error('asset content type is invalid');
  const maxBytes = MAX_ASSET_BYTES[kind];
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maxBytes) throw new Error('asset exceeds the size limit');
  const reader = response.body.getReader();
  const chunks: Buffer[] = []; let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.length;
      if (total > maxBytes) throw new Error('asset exceeds the size limit');
      chunks.push(chunk);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  if (!total) throw new Error('asset is empty');
  return 'data:' + contentType + ';base64,' + Buffer.concat(chunks).toString('base64');
}
