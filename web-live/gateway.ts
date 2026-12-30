import fs from 'node:fs/promises';
import path from 'node:path';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';


const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 5185;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_ASSET_BYTES = 64 * 1024 * 1024;
const AUTH_ROUTES = new Set(['POST /v1/login', 'POST /v1/logout', 'GET /v1/me']);
const REFERENCE_OPS = new Set(['capabilities', 'consent.get', 'consent.set', 'voice.enroll', 'voice.status', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit', 'shot.poll', 'asset.get']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

type Json = Record<string, unknown>;
type FetchLike = typeof fetch;

export interface GatewayOptions {
  staticRoot?: string;
  authOrigin?: string;
  mediaOrigin?: string;
  historyDbPath?: string;
  dataDirectory?: string;
  host?: string;
  port?: number;
  fetchImpl?: FetchLike;
  assetMaxBytes?: number;
}

export interface GatewayRuntime {
  server: Server;
  close(): Promise<void>;
  address(): { host: string; port: number };
}

function fail(message: string, status = 400): never {
  const error = new Error(message) as Error & { statusCode?: number };
  error.statusCode = status;
  throw error;
}

function origin(value: string | undefined, field: string, allowUnset = true): string | undefined {
  if (!value) {
    if (allowUnset) return undefined;
    fail(`${field}未配置`, 500);
  }
  let parsed: URL;
  try { parsed = new URL(value!); } catch { fail(`${field}格式无效`, 500); }
  const loopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash ||
      (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:'))) {
    fail(`${field}必须是HTTPS或loopback HTTP地址`, 500);
  }
  return parsed.origin;
}

function configuredOrigin(value: string | undefined): string | undefined {
  return origin(value, 'REFERENCE_WEB_AUTH_ORIGIN', true);
}

function requestOrigin(req: IncomingMessage): string | undefined {
  const value = req.headers.origin;
  return typeof value === 'string' ? value : undefined;
}

function hostName(req: IncomingMessage): string {
  const value = req.headers.host;
  if (!value) fail('缺少Host', 400);
  let parsed: URL;
  try { parsed = new URL(`http://${value}`); } catch { fail('Host无效', 400); }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) fail('只允许loopback Host', 403);
  return parsed.hostname;
}

function sameOriginAllowed(req: IncomingMessage, localOrigin: string): void {
  hostName(req);
  const requestOriginValue = requestOrigin(req);
  if (requestOriginValue && requestOriginValue !== localOrigin) fail('Origin不被允许', 403);
}

function noStore(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  noStore(res);
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length });
  res.end(payload);
}

function sendError(res: ServerResponse, error: unknown): void {
  const status = Number((error as { statusCode?: number })?.statusCode) || 500;
  sendJson(res, status, { success: false, error: error instanceof Error ? error.message : '网关请求失败' });
}

async function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declared) && declared > limit) fail('请求体过大', 413);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += data.length;
    if (total > limit) fail('请求体过大', 413);
    chunks.push(data);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Json> {
  const body = await readBody(req, limit);
  if (!body.length) return {};
  try { return JSON.parse(body.toString('utf8')) as Json; } catch { fail('JSON请求体无效', 400); }
}

function bearer(req: IncomingMessage, required = true): string | undefined {
  const value = req.headers.authorization;
  if (!value) { if (required) fail('需要登录', 401); return undefined; }
  const match = /^Bearer ([A-Za-z0-9._~+/-]{16,4096})$/.exec(value);
  if (!match) fail('Authorization格式无效', 401);
  return match[1];
}

async function upstream(
  fetchImpl: FetchLike,
  base: string,
  route: string,
  init: RequestInit,
  timeoutMs = 15_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(new URL(route, base), { ...init, body: init.body instanceof Buffer ? new Uint8Array(init.body) : init.body, redirect: 'error', signal: controller.signal });
  } finally { clearTimeout(timer); }
}

async function upstreamJson(response: Response): Promise<Json> {
  const body = await response.text();
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { fail('上游返回非JSON', 502); }
  if (!response.ok) {
    const error = (parsed as Json)?.error;
    fail(typeof error === 'string' ? error : '上游请求失败', response.status >= 400 && response.status < 500 ? response.status : 502);
  }
  return parsed as Json;
}

function authHeader(token: string | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function parsedStructure(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { shots: [] };
  const source = value as Json;
  return { ...source, shots: Array.isArray(source.shots) ? source.shots : [] };
}

function hasRealDialogue(shot: unknown): boolean {
  if (!shot || typeof shot !== 'object') return false;
  const item = shot as Json;
  return (typeof item.audioContent === 'string' && item.audioContent.trim().length > 0) ||
    (typeof item.dialogue === 'string' && item.dialogue.trim().length > 0);
}

function parseSnapshotScript(script: unknown): Json {
  if (typeof script !== 'string' || !script.trim()) return { shots: [] };
  const shots: Json[] = [];
  const blocks = script.split(/(?=Shot\s*\d+|镜头\s*\d+)/i);
  for (const block of blocks) {
    const number = /(?:Shot|镜头)\s*(\d+)/i.exec(block)?.[1];
    if (!number) continue;
    const dialogue = /(?:audioContent|dialogue|台词|对白)\s*[:：|]\s*([^\n]+)/i.exec(block)?.[1]?.trim();
    const item: Json = { shotNumber: Number(number) };
    if (dialogue) item.audioContent = dialogue;
    shots.push(item);
  }
  return { shots };
}

function normalizeHistoryItem(value: unknown): Json {
  const row = value && typeof value === 'object' ? value as Json : {};
  if (Array.isArray(row.snapshots)) return { id: typeof row.id === 'string' ? row.id : '', title: typeof row.title === 'string' ? row.title : '', parsedStructure: parsedStructure(row.parsedStructure), snapshots: row.snapshots.map(item => { const snapshot = item && typeof item === 'object' ? item as Json : {}; return { id: typeof snapshot.id === 'string' ? snapshot.id : '', title: typeof snapshot.title === 'string' ? snapshot.title : '', parsedStructure: parsedStructure(snapshot.parsedStructure) }; }) };
  return referenceHistoryItem(row);
}

export function referenceHistoryItem(row: Json): Json {
  const parsed = parsedStructure(row.parsedStructure ?? row.parsed_structure ?? {});
  const rawRefinement = row.refinementHistory ?? row.refinement_history ?? [];
  const refinements = Array.isArray(rawRefinement) ? rawRefinement : [];
  const snapshots = refinements.map((entry, index) => {
    const item = entry && typeof entry === 'object' ? entry as Json : {};
    const snapshot = item.parsedStructure ?? item.parsed_structure ?? parseSnapshotScript(item.scriptSnapshot ?? item.script_snapshot);
    return {
      id: typeof item.id === 'string' ? item.id : `snapshot-${index + 1}`,
      title: typeof item.title === 'string' ? item.title : `版本 ${Number(item.round || index + 1)}`,
      parsedStructure: parsedStructure(snapshot),
    };
  });
  return {
    id: typeof row.id === 'string' ? row.id : '',
    title: typeof row.title === 'string' ? row.title : '',
    parsedStructure: parsed,
    snapshots,
  };
}

function loadSqliteRows(dbPath: string, ownerId: string): Json[] {
  let Database: any;
  try { Database = require('better-sqlite3'); } catch { fail('REFERENCE_WEB_HISTORY_DB需要better-sqlite3', 503); }
  const db = new Database(`file:${dbPath}?mode=ro`, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare(`SELECT id, title, parsed_structure_json, refinement_history_json FROM history_records WHERE owner_id = ? ORDER BY created_at DESC`).all(ownerId) as Json[];
    return rows.map(row => ({ id: row.id, title: row.title, parsedStructure: parseJson(row.parsed_structure_json), refinementHistory: parseJson(row.refinement_history_json) }));
  } finally { db.close(); }
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

async function validateUpstreamOwner(fetchImpl: FetchLike, authOrigin: string, token: string): Promise<string> {
  const response = await upstream(fetchImpl, authOrigin, '/v1/me', { method: 'GET', headers: authHeader(token) });
  const body = await upstreamJson(response);
  const user = body.user;
  if (!user || typeof user !== 'object' || typeof (user as Json).id !== 'string' || !(user as Json).id) fail('上游未返回有效owner', 401);
  return (user as Json).id as string;
}

function isAllowedMediaOrigin(url: URL, originValue: string): boolean {
  try { return url.origin === originValue; } catch { return false; }
}

function decodeDataUrl(value: string): { mime: string; bytes: Buffer } {
  const match = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) fail('素材必须是受控data URL', 400);
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length) fail('素材为空', 400);
  return { mime: match[1].toLowerCase(), bytes };
}

function validateMp4(bytes: Buffer): void {
  const limit = Math.min(bytes.length, 64);
  let found = false;
  for (let index = 0; index + 8 <= limit; index += 1) if (bytes.subarray(index + 4, index + 8).toString('ascii') === 'ftyp') found = true;
  if (!found) fail('MP4缺少有效ftyp', 502);
}

async function mediaResponse(
  res: ServerResponse,
  content: unknown,
  mediaOrigin: string,
  fetchImpl: FetchLike,
  maxBytes: number,
): Promise<void> {
  if (typeof content !== 'string') fail('上游素材内容无效', 502);
  let mime = '';
  let bytes: Buffer;
  if (content.startsWith('data:')) {
    const decoded = decodeDataUrl(content);
    mime = decoded.mime; bytes = decoded.bytes;
  } else {
    let url: URL;
    try { url = new URL(content); } catch { fail('上游素材URL无效', 502); }
    if (url.protocol !== 'https:' || !isAllowedMediaOrigin(url, mediaOrigin)) fail('素材URL不在可信origin', 502);
    const response = await upstream(fetchImpl, mediaOrigin, url.pathname + url.search, { method: 'GET' });
    if (!response.ok) fail('素材下载失败', 502);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > maxBytes) fail('素材过大', 413);
    bytes = Buffer.from(await response.arrayBuffer());
    mime = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  }
  if (bytes.length > maxBytes) fail('素材过大', 413);
  if (!['audio/', 'image/', 'video/'].some(prefix => mime.startsWith(prefix))) fail('素材MIME不支持', 502);
  if (mime === 'video/mp4') validateMp4(bytes);
  noStore(res);
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length, 'Content-Disposition': 'inline' });
  res.end(bytes);
}

function staticFilePath(root: string, pathname: string): string {
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { fail('路径编码无效', 400); }
  if (decoded.includes('\0')) fail('路径无效', 400);
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const target = path.resolve(root, relative);
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) fail('路径逃逸', 403);
  return target;
}

function contentType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.wav': 'audio/wav' } as Record<string, string>)[ext] || 'application/octet-stream';
}

export function createGatewayServer(options: GatewayOptions = {}): GatewayRuntime {
  const staticRoot = path.resolve(options.staticRoot || path.join(process.cwd(), 'web-live', 'dist'));
  const authOrigin = configuredOrigin(options.authOrigin ?? process.env.REFERENCE_WEB_AUTH_ORIGIN);
  const mediaOrigin = origin(options.mediaOrigin ?? process.env.REFERENCE_WEB_MEDIA_ORIGIN, 'REFERENCE_WEB_MEDIA_ORIGIN', true);
  const fetchImpl = options.fetchImpl || fetch;
  const host = options.host || DEFAULT_HOST;
  if (!LOOPBACK_HOSTS.has(host)) fail('网页展示只能在本机运行，禁止部署成远端视频服务', 500);
  const port = options.port ?? DEFAULT_PORT;
  const assetMaxBytes = options.assetMaxBytes ?? MAX_ASSET_BYTES;
  const dataDirectory = path.resolve(options.dataDirectory || process.env.REFERENCE_WEB_DATA_DIR || path.join(staticRoot, '..', 'data'));
  const localQueues = new Map<string, Promise<Json>>();
  const callLocal = async (token: string, input: Json): Promise<Json> => {
    if (!authOrigin) fail('认证服务未配置', 503);
    const ownerId = await validateUpstreamOwner(fetchImpl, authOrigin, token);
    const previous = localQueues.get(ownerId) || Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      const assertCurrent = async () => {
        if (await validateUpstreamOwner(fetchImpl, authOrigin, token) !== ownerId) fail('登录账号已变更', 401);
      };
      const runtime = createLocalReferenceRuntime({ dataDirectory, ownerId, forbiddenOrigins: [authOrigin], fetch: fetchImpl, assertCurrent });
      return runtime.call(input);
    });
    localQueues.set(ownerId, run);
    try { return await run; }
    catch (error) {
      const code = (error as { code?: string })?.code;
      if (code) fail(error instanceof Error ? error.message : '本地模型操作失败', code === 'ASSET_NOT_FOUND' ? 404 : code === 'PROVIDER_ERROR' ? 502 : code === 'PROVIDER_NOT_CONFIGURED' ? 503 : 400);
      throw error;
    } finally { if (localQueues.get(ownerId) === run) localQueues.delete(ownerId); }
  };
  const server = http.createServer(async (req, res) => {
    try {
      const local = `http://${host}:${(server.address() as { port?: number })?.port || port}`;
      sameOriginAllowed(req, local);
      const method = req.method || 'GET';
      if (/%2e|%2f|%5c/i.test(req.url || '') && /(?:%2e){2}|\.\./i.test(req.url || '')) fail('路径逃逸', 403);
      const url = new URL(req.url || '/', local);
      noStore(res);
      if (url.pathname === '/live/status' && method === 'GET') {
        sendJson(res, 200, { success: true, data: { authConfigured: Boolean(authOrigin), historyConfigured: Boolean(options.historyDbPath || process.env.REFERENCE_WEB_HISTORY_DB), ...(authOrigin ? { authOrigin } : {}) } });
        return;
      }
      if (url.pathname === '/live/history' && method === 'GET') {
        if (!authOrigin) fail('认证服务未配置', 503);
        const token = bearer(req);
        const ownerId = await validateUpstreamOwner(fetchImpl, authOrigin, token!);
        const rows = options.historyDbPath || process.env.REFERENCE_WEB_HISTORY_DB
          ? loadSqliteRows(options.historyDbPath || process.env.REFERENCE_WEB_HISTORY_DB!, ownerId).map(referenceHistoryItem)
          : [];
        sendJson(res, 200, { success: true, data: { items: rows } });
        return;
      }
      if (url.pathname.startsWith('/live/asset/') && method === 'GET') {
        if (!authOrigin) fail('认证服务未配置', 503);
        const token = bearer(req); const assetId = decodeURIComponent(url.pathname.slice('/live/asset/'.length));
        if (!/^[A-Za-z0-9._:-]{1,200}$/.test(assetId)) fail('素材ID无效', 400);
        const data = await callLocal(token!, { op: 'asset.get', assetId });
        let content = data.content;
        if (typeof content !== 'string' || !content.startsWith('data:')) fail('本地素材尚未就绪', 502);
        if (data.kind === 'video') content = content.replace('data:application/octet-stream;', 'data:video/mp4;');
        await mediaResponse(res, content, mediaOrigin || '', fetchImpl, assetMaxBytes);
        return;
      }
      const route = `${method} ${url.pathname}`;
      if (AUTH_ROUTES.has(route)) {
        if (!authOrigin) fail('认证服务未配置', 503);
        let body: string | undefined;
        if (url.pathname === '/v1/login') {
          const input = await readJson(req, 16384);
          if (typeof input?.username !== 'string' || typeof input?.password !== 'string') fail('登录信息无效', 400);
          // 鉴权只转发身份字段，不能夹带模型凭据、脚本或媒体内容。
          body = JSON.stringify({ username: input.username, password: input.password });
        } else req.resume();
        const headers: Record<string, string> = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...authHeader(bearer(req, false)) };
        const response = await upstream(fetchImpl, authOrigin, url.pathname, { method, headers, body });
        const payload = await response.text(); noStore(res); res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json', 'Content-Length': Buffer.byteLength(payload) }); res.end(payload); return;
      }
      if (url.pathname === '/api/reference-video' && method === 'POST') {
        if (!authOrigin) fail('认证服务未配置', 503);
        const token = bearer(req); const body = await readJson(req, 32 * 1024 * 1024); const op = typeof body?.op === 'string' ? body.op : '';
        if (!REFERENCE_OPS.has(op)) fail('本人出镜操作未被网关允许', 403);
        const data = await callLocal(token!, body);
        sendJson(res, 200, { success: true, data }); return;
      }
      if (method !== 'GET' && method !== 'HEAD') fail('方法不允许', 405);
      const filePath = staticFilePath(staticRoot, url.pathname);
      let stat: Awaited<ReturnType<typeof fs.stat>>;
      try { stat = await fs.stat(filePath); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('文件不存在', 404); throw error; }
      if (!stat.isFile()) fail('文件不存在', 404);
      const data = method === 'HEAD' ? undefined : await fs.readFile(filePath);
      noStore(res); res.writeHead(200, { 'Content-Type': contentType(filePath), 'Content-Length': stat.size }); res.end(data);
    } catch (error) { if (!res.headersSent) sendError(res, error); else res.destroy(); }
  });
  let actualAddress: { host: string; port: number } | undefined;
  const listen = server.listen(port, host, () => { const address = server.address(); if (address && typeof address !== 'string') actualAddress = { host, port: address.port }; });
  void listen;
  return { server, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())), address: () => actualAddress || { host, port } };
}

if (process.argv[1] && path.basename(process.argv[1]) === 'gateway.ts') {
  const runtime = createGatewayServer();
  runtime.server.on('listening', () => { const address = runtime.server.address(); if (address && typeof address !== 'string') process.stdout.write(`web-live gateway listening on http://127.0.0.1:${address.port}\n`); });
}