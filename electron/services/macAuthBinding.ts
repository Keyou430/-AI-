import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AuthError } from './authError';
import { validateAuthUrl } from './remoteAuthService';

const bindingName = 'auth-server-binding.json';
const maxBodyBytes = 16 * 1024;

function validUrl(value: unknown): string {
  if (typeof value !== 'string' || value !== value.trim() || !/^https:\/\/[^/?#]+\/?$/i.test(value)) {
    throw new AuthError('AUTH_CONFIG_INVALID', '授权服务必须使用 HTTPS 根地址');
  }
  return validateAuthUrl(value);
}

export function getMacBindingState(configDirectory: string, deviceDirectory: string): 'missing' | 'ready' {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(configDirectory, 'auth-config.json'), 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid config');
    if (config.binding === undefined) { validUrl(config.url); return 'ready'; }
    if (config.binding !== 'installation') throw new Error('Invalid binding mode');
    let data: string;
    try { data = fs.readFileSync(path.join(deviceDirectory, bindingName), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // 悬空符号链接属于损坏，而不是尚未配置。
        try { fs.lstatSync(path.join(deviceDirectory, bindingName)); }
        catch (linkError) { if ((linkError as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'; throw linkError; }
      }
      throw error;
    }
    const binding = JSON.parse(data);
    if (!binding || typeof binding !== 'object' || Array.isArray(binding) || binding.version !== 1) throw new Error('Invalid binding');
    validUrl(binding.url);
    return 'ready';
  } catch {
    throw new AuthError('AUTH_CONFIG_INVALID', '授权配置损坏或无法读取，请检查文件和访问权限');
  }
}

async function probe(url: string, route: string, expectedStatus: number, signal: AbortSignal | undefined, fetcher: typeof globalThis.fetch): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    const cancel = () => { controller.abort(); reject(new AuthError('AUTH_BINDING_CANCELLED', '授权绑定已取消')); };
    onAbort = cancel;
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => { controller.abort(); reject(new AuthError('AUTH_BINDING_TIMEOUT', '授权服务探测超时')); }, 8000);
  });
  try {
    await Promise.race([interrupted, (async () => {
      const response = await fetcher(url + route, { method: 'GET', redirect: 'error', signal: controller.signal });
      if (response.status !== expectedStatus || !response.body) throw new Error('Unexpected response');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBodyBytes) { void reader.cancel().catch(() => {}); throw new Error('Response too large'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          (route === '/health' ? body.success !== true : body.success !== false || body.errorCode !== 'AUTH_REQUIRED')) {
        throw new Error('Unexpected response');
      }
    })()]);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('AUTH_BINDING_PROBE_FAILED', '授权服务验证失败，请检查地址和服务状态');
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

export async function saveMacAuthBinding(deviceDirectory: string, rawUrl: unknown, options: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {}): Promise<void> {
  const url = validUrl(rawUrl);
  if (options.signal?.aborted) throw new AuthError('AUTH_BINDING_CANCELLED', '授权绑定已取消');
  const file = path.join(deviceDirectory, bindingName);
  try {
    await fs.promises.lstat(file);
    throw new AuthError('AUTH_BINDING_EXISTS', '授权绑定已存在，不能覆盖');
  } catch (error) {
    if (error instanceof AuthError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new AuthError('AUTH_BINDING_WRITE_FAILED', '授权绑定无法读取或保存，请检查权限');
  }
  await probe(url, '/health', 200, options.signal, options.fetch ?? globalThis.fetch);
  await probe(url, '/v1/me', 401, options.signal, options.fetch ?? globalThis.fetch);
  if (options.signal?.aborted) throw new AuthError('AUTH_BINDING_CANCELLED', '授权绑定已取消');
  const temporaryFile = path.join(deviceDirectory, `.${bindingName}.${randomUUID()}.tmp`);
  let handle: fs.promises.FileHandle | undefined;
  let created = false;
  try {
    handle = await fs.promises.open(temporaryFile, 'wx', 0o600);
    created = true;
    if (options.signal?.aborted) throw new AuthError('AUTH_BINDING_CANCELLED', '授权绑定已取消');
    await handle.writeFile(JSON.stringify({ version: 1, url }), 'utf8');
    await handle.sync();
    await handle.close(); handle = undefined;
    if (options.signal?.aborted) throw new AuthError('AUTH_BINDING_CANCELLED', '授权绑定已取消');
    // 硬链接仅在目标不存在时原子提交，避免崩溃留下半成品或覆盖已有绑定。
    await fs.promises.link(temporaryFile, file);
  } catch (error) {
    if (error instanceof AuthError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && created) throw new AuthError('AUTH_BINDING_EXISTS', '授权绑定已存在，不能覆盖');
    throw new AuthError('AUTH_BINDING_WRITE_FAILED', '授权绑定保存失败，请检查权限');
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (created) await fs.promises.unlink(temporaryFile).catch(() => {});
  }
}
