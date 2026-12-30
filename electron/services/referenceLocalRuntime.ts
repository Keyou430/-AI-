import fs from 'node:fs';
import { REFERENCE_IMAGE_MAX_BYTES } from '../shared/referenceVideoCapabilities';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AuthError } from './authError';
import { createReferenceDiagnostics, type ReferenceDiagnosticOptions } from './referenceDiagnostics';
import { ReferenceCloudService } from './referenceModelRuntime';
import { validateReferenceRouting } from './referenceProviderRouting';
import type { ReferenceRouting } from './referenceProviderTypes';

type Scope = 'portrait' | 'voice';
const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' };
const mimeTypes = Object.fromEntries(Object.entries(extensions).map(([mime, extension]) => [extension, mime]));
const emptyRouting: ReferenceRouting = { active: { voice: '', frame: '', video: '' }, profiles: {} };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

/** 只落本机文件，不监听端口；持久化记录仅保存内部引用，发模型时才转为内联数据。 */
class LocalReferenceMedia {
  readonly configured = true;
  private readonly ownerKey: string;
  constructor(private readonly root: string, private readonly ownerId: string) { this.ownerKey = digest(ownerId).slice(0, 32); }

  private checkOwner(ownerId: string) { if (ownerId !== this.ownerId) throw new Error('素材不属于当前账号'); }
  private checkPath(file: string) {
    const relative = path.relative(fs.realpathSync(this.root), fs.realpathSync(file));
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep) || fs.lstatSync(file).isSymbolicLink()) throw new Error('本地素材路径无效');
  }

  put(ownerId: string, scope: Scope, dataUrl: string): string {
    this.checkOwner(ownerId);
    const canonical = dataUrl.replace(/^data:audio[/]mp3;/, 'data:audio/mpeg;').replace(/^data:audio[/]x-wav;/, 'data:audio/wav;');
    const match = /^data:([a-z0-9/+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(canonical);
    if (!match || !extensions[match[1]] || (scope === 'portrait') !== match[1].startsWith('image/')) throw new Error('本地素材类型无效');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > (scope === 'portrait' ? REFERENCE_IMAGE_MAX_BYTES : 50 * 1024 * 1024)) throw new Error('本地素材大小超出限制');
    const directory = path.join(this.root, scope);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.checkPath(directory);
    const name = digest(bytes) + '.' + extensions[match[1]];
    const file = path.join(directory, name);
    if (!fs.existsSync(file)) fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    else this.checkPath(file);
    return 'local-reference://' + scope + '/' + this.ownerKey + '/' + name;
  }

  resolve(ownerId: string, location: string): string {
    this.checkOwner(ownerId);
    const url = new URL(location);
    const parts = url.pathname.split('/');
    if (url.protocol !== 'local-reference:' || !['portrait', 'voice'].includes(url.hostname) || url.username || url.password || url.port || url.search || url.hash ||
        parts.length !== 3 || parts[1] !== this.ownerKey || !/^[a-f0-9]{64}[.](png|jpg|webp|wav|mp3|m4a)$/.test(parts[2])) throw new Error('本地素材引用无效');
    const file = path.join(this.root, url.hostname, parts[2]);
    this.checkPath(file);
    const bytes = fs.readFileSync(file);
    if (digest(bytes) !== parts[2].split('.')[0]) throw new Error('本地素材内容已变更');
    const mime = mimeTypes[parts[2].split('.')[1]];
    if ((url.hostname === 'portrait') !== mime.startsWith('image/')) throw new Error('本地素材用途无效');
    return 'data:' + mime + ';base64,' + bytes.toString('base64');
  }

  revoke(ownerId: string, scope: Scope) {
    this.checkOwner(ownerId);
    const directory = path.join(this.root, scope);
    if (!fs.existsSync(directory)) return;
    this.checkPath(directory);
    // 仅删除本运行器创建的哈希文件，不递归删除，不触碰其他账号或用户素材目录。
    for (const name of fs.readdirSync(directory)) {
      if (!/^[a-f0-9]{64}[.](png|jpg|webp|wav|mp3|m4a)$/.test(name)) continue;
      const file = path.join(directory, name);
      this.checkPath(file);
      if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
    }
  }
}

export interface LocalReferenceRuntimeOptions extends ReferenceDiagnosticOptions {
  dataDirectory: string;
  ownerId: string;
  defaultMaterialUse?: boolean;
  forbiddenOrigins?: string[];
  fetch?: typeof fetch;
  assertCurrent?: () => void | Promise<void>;
  signal?: AbortSignal;
}

export function createLocalReferenceRuntime(options: LocalReferenceRuntimeOptions) {
  const diagnostics = createReferenceDiagnostics(options);
  if (typeof options.ownerId !== 'string' || !options.ownerId.trim() || options.ownerId.length > 128) throw new Error('本地运行器缺少有效账号');
  const ownerDirectory = path.join(path.resolve(options.dataDirectory), digest(options.ownerId).slice(0, 32));
  const media = new LocalReferenceMedia(path.join(ownerDirectory, 'inputs'), options.ownerId);
  const forbidden = new Set((options.forbiddenOrigins || []).map(value => new URL(value).origin));
  const fetchImpl = options.fetch || fetch;
  const assertCurrent = async () => {
    options.signal?.throwIfAborted();
    await options.assertCurrent?.();
  };
  const guardedFetch: typeof fetch = async (input, init) => {
    const started = performance.now();
    const kind = init?.method === 'POST' ? 'POST' : 'GET';
    try {
      await assertCurrent();
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (forbidden.has(url.origin)) throw new Error('鉴权服务器不能接收视频业务内容或模型密钥');
      const signals = [options.signal, init?.signal, AbortSignal.timeout(150000)].filter((value): value is AbortSignal => !!value);
      const response = await fetchImpl(input, { ...init, redirect: 'error', ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) });
      await assertCurrent();
      const durationMs = Math.round(performance.now() - started);
      // HTTP 元信息可诊断限流/鉴权/上游故障；不记录地址、请求头、响应正文或签名下载链接。
      if (!response.ok) diagnostics.failure('reference.network.failed', kind, Object.assign(new Error('Model HTTP request failed'), { status: response.status }), 'REFERENCE_HTTP_ERROR', durationMs);
      else diagnostics.write('info', 'reference.network.completed', { kind, outcome: 'success', durationMs, reason: 'HTTP_' + response.status });
      return response;
    } catch (error) {
      diagnostics.failure('reference.network.failed', kind, error, 'REFERENCE_NETWORK_ERROR', Math.round(performance.now() - started));
      throw error;
    }
  };
  // 不读取服务器模型环境变量；仅使用本机原系统设置显式选定的路由。
  const service = new ReferenceCloudService({ dataDirectory: ownerDirectory, mediaHost: media, defaultMaterialUse: options.defaultMaterialUse ?? true, providers: [], providerFetch: guardedFetch, maxInlineBytes: 70 * 1024 * 1024, logger: options.logger, operationId: diagnostics.operationId });
  return {
    async call(request: Record<string, unknown>): Promise<Record<string, unknown>> {
      await assertCurrent();
      const { referenceRouting, ...input } = request;
      const routing = referenceRouting === undefined ? emptyRouting : validateReferenceRouting(referenceRouting);
      // 能力检查本身不发网络请求，但也拒绝误把鉴权地址配置成模型入口。
      for (const profile of Object.values(routing.profiles)) {
        if (forbidden.has(new URL(profile.endpoint).origin)) throw new Error('请勿将鉴权服务器地址配置为模型接口');
      }
      const result = await service.execute(options.ownerId, input, routing);
      await assertCurrent();
      if (!result.success) throw Object.assign(new AuthError(result.error.code, result.error.message), result.error.providerFailure ? {providerFailure:result.error.providerFailure} : {});
      const data = { ...result.data };
      if (typeof data.content === 'string' && data.content.startsWith('local-reference:')) data.content = media.resolve(options.ownerId, data.content);
      if (input.op === 'capabilities') { data.execution = 'local'; data.storage = 'local'; }
      return data;
    },
  };
}
