import { createSingleVideoPlan, startSingleVideoWork, advanceSingleVideoWork } from './referenceSingleVideoWorkflow';
import { createCompletePlan, startCompleteWork, advanceCompleteWork, recoverCompleteVideo, publicCompleteTask, type PreparedCompletePlan, type CompleteWork, type CompleteAsset, type CompleteDependencies } from './referenceCompleteWorkflow';
import { preflightReferenceCompleteMedia, probeReferenceAudioDuration, prepareReferenceMasterFrame, buildReferenceSrt } from './referenceProjectMedia';
import type { ReferenceRenderOptions } from './referenceMedia';
import type { ReferenceCompletePlan, ReferenceProjectTask, ReferenceProjectSettings } from '../../src/types/referenceProject';
import { createHash, randomUUID } from 'node:crypto';
import {safeProviderFailure,providerFailureMessage,type ReferenceProviderFailure} from './referenceProviderFailure';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateReferenceVideoBatch, validateVoiceRange, type ReferenceMediaImportDriver, type ReferenceImportKind } from './referenceMediaImport';
import { createReferenceDiagnostics, referenceDiagnosticAction, type ReferenceDiagnosticOptions } from './referenceDiagnostics';

import { REFERENCE_IMAGE_MAX_COUNT, REFERENCE_IMAGE_MAX_BYTES, REFERENCE_AUDIO_MAX_BYTES, REFERENCE_AUDIO_MIME_TYPES } from '../shared/referenceVideoCapabilities';
type JsonRecord = Record<string, unknown>;
export type ReferenceVideoOp = 'state' | 'consent' | 'assets.import' | 'assets.media.import' | 'assets.voice.extract' | 'assets.record' | 'voice.enroll' | 'voice.status' | 'voice.binding' | 'voice.recover' | 'voice.preview' | 'history.list' | 'project.create' | 'project.dialogue.update' | 'project.new' | 'project.list' | 'project.select' | 'shot.update' | 'shot.audio' | 'shot.frame' | 'shot.confirm' | 'shot.submit' | 'shot.poll' | 'shot.adopt' | 'project.export' | 'asset.preview' | 'assets.remove' | 'assets.rename' | 'voice.select' | 'shot.download' | 'project.preview' | 'project.status' | 'project.plan' | 'project.start' | 'project.advance' | 'project.pause' | 'project.resume' | 'project.recover';
export interface ReferenceVideoRequest { op: ReferenceVideoOp; [key: string]: unknown; }
export interface ReferenceVideoResponse<T = unknown> { success: boolean; data?: T; error?: string; errorCode?: string; operationId?: string; providerFailure?: ReferenceProviderFailure; }
export interface ReferenceVideoAsset { id: string; name: string; type: string; size?: number; durationMs?: number; hasAudio?: boolean; scene?: string; role?: string; sceneGroup?: string; isPrimary?: boolean; status?: 'local' | 'uploaded' | 'failed'; previewUrl?: string; }
export interface ReferenceVideoConsent { likeness: boolean; voice: boolean; updatedAt?: string; }
export interface ReferenceVideoShot { id: string; shotNumber: number; title?: string; scene?: string; scriptId?: string; snapshotId?: string; storyboardId?: string; audioConfirmed?: boolean; frameConfirmed?: boolean; status?: 'draft' | 'auditioning' | 'queued' | 'processing' | 'ready' | 'failed' | 'adopted'; audioPreviewUrl?: string; framePreviewUrl?: string; videoPreviewUrl?: string; dialogue?: string; audioPrepared?: boolean; framePrepared?: boolean; }
export interface ReferenceVideoProject { id: string; title: string; scriptId: string; source?: 'history' | 'text'; snapshotId?: string; dialogueText?: string; shots: ReferenceVideoShot[]; settings?: ReferenceProjectSettings; plan?: ReferenceCompletePlan; task?: ReferenceProjectTask; completeReady?: boolean; generatedVideoCount?:number; }

type HistoryItem = JsonRecord & { id?: string; scriptId?: string; title?: string; snapshots?: unknown[]; versions?: unknown[]; parsedStructure?: JsonRecord };
interface StoredAsset extends ReferenceVideoAsset { relativePath: string; bytesSha256: string; role?: string; sceneGroup?: string; isPrimary?: boolean; }
interface StoredShot extends ReferenceVideoShot { audioText?: string; frameAssetId?: string; audioAssetId?: string; audioPath?: string; cloudShotId?: string; videoAssetId?: string; videoPath?: string; framePath?: string; }
interface StoredProject extends Omit<ReferenceVideoProject, 'shots'> { ownerId: string; shots: StoredShot[]; consent: ReferenceVideoConsent; planned?: PreparedCompletePlan; planFingerprint?: string; complete?: CompleteWork; }
interface OwnerStore { referenceAudioId?: string | null; activeProjectId?: string | null; consent: ReferenceVideoConsent; consentRevoked?: Partial<Record<'likeness' | 'voice', boolean>>; assets: StoredAsset[]; projects: StoredProject[]; voiceId?: string; voiceStatus?: 'pending' | 'ready' | 'failed'; paidRequests?: Record<string, { op: string; fingerprint: string; status: 'pending' | 'done' }>; }

export interface ReferenceDesktopBridgeDeps extends ReferenceDiagnosticOptions {
  root: string;
  /** 当前桌面自用流程的有效使用权限，不改写历史点击/撤回记录。 */
  defaultMaterialUse?: boolean;
  listHistory(ownerId: string, search?: string): Promise<HistoryItem[]>;
  getHistory(ownerId: string, id: string): Promise<HistoryItem | undefined>;
  exportVideo(shots: Array<{ type: 'talk'; videoPath?: string; audioPath?: string } | { type: 'scene'; imagePath: string; durationSec: number }>, outputPath: string, options?: ReferenceRenderOptions): Promise<{ outputPath?: string; path?: string } | string>;
  media?: ReferenceMediaImportDriver;
  completeMedia?: { preflight(): Promise<void>; measureAudio(filePath: string): Promise<number>; prepareFrame(source: string, output: string, ratio: '9:16'|'16:9'): Promise<void>; };
  chooseExportDirectory?: (ownerId: string, project: ReferenceVideoProject) => Promise<string | undefined>;
  chooseExport?: (ownerId: string, project: ReferenceVideoProject) => Promise<string | undefined>;
  cloud?: (ownerId: string, request: JsonRecord) => Promise<ReferenceVideoResponse | JsonRecord>;
  providerConfigured?: () => boolean | Promise<boolean>;
  assertCurrent?: () => void | Promise<void>;
  now?: () => string;
  id?: () => string;
}

const MAX_IMAGE_BYTES = REFERENCE_IMAGE_MAX_BYTES;
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const AUDIO_TYPES = new Set(['audio/webm', 'audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg']);
const CHARGED_OPS = new Set(['voice.enroll', 'voice.preview', 'shot.audio', 'shot.frame', 'shot.submit']);

function fail(message: string): never { throw new Error(message); }
function text(value: unknown, field: string): string { if (typeof value !== 'string' || !value.trim()) fail(`${field}不能为空`); return value.trim(); }
function record(value: unknown, field: string): JsonRecord { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${field}格式无效`); return value as JsonRecord; }
function asArray(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function owner(value: string): string { return text(value, 'ownerId'); }
function ownerKey(ownerId: string): string { return createHash('sha256').update(ownerId).digest('hex').slice(0, 32); }
function extension(mime: string): string { return ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'audio/webm': '.webm', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'video/mp4': '.mp4', 'video/webm': '.webm' } as Record<string, string>)[mime] || '.bin'; }
function decodeBase64(value: unknown): Buffer { const raw = text(value, 'data').replace(/^data:[^;]+;base64,/, ''); if (!/^[A-Za-z0-9+/]*={0,2}$/.test(raw) || raw.length % 4 === 1) fail('媒体内容不是有效 Base64'); const bytes = Buffer.from(raw, 'base64'); if (!bytes.length) fail('媒体内容为空'); return bytes; }
function dataUrl(mime: string, bytes: Buffer): string { return `data:${mime};base64,${bytes.toString('base64')}`; }
function isInside(root: string, candidate: string): boolean { const relative = path.relative(root, candidate); return relative === '' || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)); }

export class ReferenceDesktopBridge {
  private readonly now: () => string;
  private readonly id: () => string;
  private readonly loaded = new Map<string, OwnerStore>();
  private readonly diagnostics: ReturnType<typeof createReferenceDiagnostics>;
  constructor(private readonly deps: ReferenceDesktopBridgeDeps) {
    this.diagnostics = createReferenceDiagnostics(deps);
    if (!path.isAbsolute(deps.root)) fail('reference bridge root必须是绝对路径');
    this.now = deps.now || (() => new Date().toISOString()); this.id = deps.id || randomUUID;
  }

  async run(ownerId: string, request: ReferenceVideoRequest, context?: unknown): Promise<ReferenceVideoResponse> {
    void context;
    const kind = referenceDiagnosticAction(request?.op);
    const started = performance.now();
    const diagnostic = this.diagnostics.enabled ? { operationId: this.diagnostics.operationId } : {};
    this.diagnostics.write('info', 'reference.operation.started', { kind });
    try {
      ownerId = owner(ownerId);
      await this.deps.assertCurrent?.();
      const data = await this.dispatch(ownerId, request);
      const job = data.job as JsonRecord | undefined;
      const task = (data.project as { task?: { status?: string } } | undefined)?.task;
      const taskFailed = ['project.start', 'project.advance', 'project.recover', 'project.resume', 'project.status'].includes(kind) && task?.status === 'failed';
      const outcome = data.canceled ? 'canceled' : job?.status === 'failed' || taskFailed ? 'failed' : 'success';
      this.diagnostics.write(outcome === 'failed' ? 'warn' : 'info', 'reference.operation.completed', { kind, outcome, durationMs: Math.round(performance.now() - started) });
      return { success: true, data, ...diagnostic };
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      const errorCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'REFERENCE_OPERATION_FAILED';
      this.diagnostics.failure('reference.operation.failed', kind, error, errorCode, Math.round(performance.now() - started));
      return { success: false, error: error instanceof Error ? error.message : '数字人操作失败', errorCode, providerFailure:safeProviderFailure((error as {providerFailure?:unknown})?.providerFailure), ...diagnostic };
    }
  }

  async readAsset(ownerId: string, assetId: string): Promise<Buffer> {
    const store = await this.load(owner(ownerId)); const asset = store.assets.find(item => item.id === text(assetId, 'assetId')); if (!asset) fail('素材不存在'); return fs.readFile(path.join(this.ownerDirectory(ownerId), asset.relativePath));
  }

  private async dispatch(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const modifying=new Set(['project.create','project.dialogue.update','shot.update','shot.audio','shot.frame','shot.confirm','shot.submit','shot.adopt','assets.import','assets.media.import','assets.voice.extract','assets.record','assets.remove','voice.enroll','voice.recover']);
    if(modifying.has(request?.op)){const store=await this.load(ownerId);if(store.projects.some(p=>p.complete?.status==='running'))fail('整片任务运行中，请先暂停再修改素材、音色或分镜');}
    if(['shot.update','shot.audio','shot.frame','shot.confirm','shot.submit','shot.adopt'].includes(request?.op) && request.projectId){const {project}=await this.project(ownerId,request.projectId);if(project.complete)fail('已启动整片的项目不能混用逐镜生成，请新建项目后使用高级模式；原整片与授权保持不变');}
    switch (request?.op) {
      case 'state': return this.state(ownerId,request.mode==='single-pass');
      case 'consent': return this.consent(ownerId, request);
      case 'assets.import': return this.importAssets(ownerId, request);
      case 'assets.media.import': return this.importMedia(ownerId, request);
      case 'assets.voice.extract': return this.extractVoice(ownerId, request);
      case 'assets.remove': return this.removeAsset(ownerId, request);
      case 'assets.rename': return this.renameRecording(ownerId, request);
      case 'voice.select': return this.selectReferenceAudio(ownerId, request);
      case 'assets.record': return this.recordAsset(ownerId, request);
      case 'voice.enroll': return this.voiceEnroll(ownerId, request);
      case 'voice.status': return this.voiceStatus(ownerId);
      case 'voice.binding': return this.voiceBinding(ownerId, request);
      case 'voice.recover': return this.voiceBinding(ownerId, request);
      case 'voice.preview': return this.voicePreview(ownerId, request);
      case 'history.list': return this.historyList(ownerId, request);
      case 'project.create': return this.createProject(ownerId, request);
      case 'project.dialogue.update': return this.updateProjectDialogue(ownerId, request);
      case 'project.new': return this.newProjectContext(ownerId, request);
      case 'project.list': return this.listProjects(ownerId);
      case 'project.select': return this.selectProject(ownerId, request);
      case 'project.status': return {project:this.projectView((await this.project(ownerId,request.projectId)).project)};
      case 'project.plan': return this.planComplete(ownerId, request);
      case 'project.start': return this.startComplete(ownerId, request);
      case 'project.advance': return this.advanceComplete(ownerId, request);
      case 'project.pause': return this.pauseComplete(ownerId, request);
      case 'project.resume': return this.resumeComplete(ownerId, request);
      case 'project.recover': return this.advanceComplete(ownerId, request);
      case 'shot.update': return this.updateShot(ownerId, request);
      case 'shot.audio': return this.shotAudio(ownerId, request);
      case 'shot.frame': return this.shotFrame(ownerId, request);
      case 'shot.confirm': return this.confirmShot(ownerId, request);
      case 'shot.submit': return this.shotSubmit(ownerId, request);
      case 'shot.poll': return this.shotPoll(ownerId, request);
      case 'shot.adopt': return this.shotAdopt(ownerId, request);
      case 'project.export': return this.exportProject(ownerId, request);
      case 'project.preview': return this.previewProject(ownerId, request);
      case 'shot.download': return this.downloadShot(ownerId, request);
      case 'asset.preview': return this.assetPreview(ownerId, request);
      default: fail('不支持的数字人操作');
    }
  }

  private ownerDirectory(ownerId: string): string { return path.join(this.deps.root, ownerKey(ownerId)); }
  private storePath(ownerId: string): string { return path.join(this.ownerDirectory(ownerId), 'reference-video.json'); }
  private async load(ownerId: string): Promise<OwnerStore> {
    const cached = this.loaded.get(ownerId); if (cached) return cached;
    let parsed: OwnerStore;
    try { parsed = JSON.parse(await fs.readFile(this.storePath(ownerId), 'utf8')) as OwnerStore; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const fresh: OwnerStore = { activeProjectId: null, consent: { likeness: false, voice: false }, assets: [], projects: [], paidRequests: {} };
      this.loaded.set(ownerId, fresh); return fresh;
    }
    // 只有字段缺失才迁移；保存错误不能被当成存储不存在而丢弃旧历史。
    if (!Object.prototype.hasOwnProperty.call(parsed, 'activeProjectId')) {
      parsed.activeProjectId = parsed.projects.at(-1)?.id || null;
      await this.save(ownerId, parsed);
    }
    this.loaded.set(ownerId, parsed); return parsed;
  }
  private async save(ownerId: string, store: OwnerStore): Promise<void> { const directory = this.ownerDirectory(ownerId); await fs.mkdir(directory, { recursive: true }); const temporary = path.join(directory, `reference-video.${this.id()}.tmp`); await fs.writeFile(temporary, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 }); await fs.rename(temporary, this.storePath(ownerId)); }
  private currentReferenceAudioId(store: OwnerStore): string | null {
    const recordings = store.assets.filter(asset => asset.role === 'recording' && asset.status !== 'failed' && (REFERENCE_AUDIO_MIME_TYPES as readonly string[]).includes(asset.type));
    return recordings.find(asset => asset.id === store.referenceAudioId)?.id || recordings.at(-1)?.id || null;
  }

  private async renameRecording(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    const asset = store.assets.find(item => item.id === request.assetId && item.role === 'recording');
    if (!asset) fail('音色不存在，请重新选择');
    const rawName = request.name;
    const controls = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']');
    if (typeof rawName !== 'string' || controls.test(rawName) || !rawName.trim() || rawName.trim().length > 80) fail('音色名称须为 1～80 个字符，不能包含换行或控制字符');
    const name = rawName.trim(), previousName = asset.name;
    if (name !== previousName) {
      // 只修改显示名称，不移动文件或更改已确认任务；写入失败还原内存，避免假成功。
      asset.name = name;
      try { await this.save(ownerId, store); } catch (error) { asset.name = previousName; throw error; }
      this.diagnostics.write('info', 'reference.voice.renamed', { kind: 'assets.rename', targetId: asset.id, outcome: 'success' });
    }
    return { asset: this.assetView(ownerId, asset) };
  }

  private async selectReferenceAudio(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    const asset = store.assets.find(item => item.id === request.assetId && item.role === 'recording' && item.status !== 'failed' && (REFERENCE_AUDIO_MIME_TYPES as readonly string[]).includes(item.type));
    if (!asset) fail('音色不存在或已失效，请重新选择');
    const previousId = store.referenceAudioId;
    store.referenceAudioId = asset.id;
    try { await this.save(ownerId, store); } catch (error) { store.referenceAudioId = previousId; throw error; }
    this.diagnostics.write('info', 'reference.voice.selected', { kind: 'voice.select', targetId: asset.id, outcome: 'success' });
    return { referenceAudioId: asset.id };
  }

  private async state(ownerId: string, singlePass=false): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    let capabilities: JsonRecord | undefined;
    let serviceError = this.deps.cloud ? undefined : '数字人功能尚未就绪，请检查本地配置。';
    if (this.deps.cloud) {
      try { capabilities = await this.cloudAction(ownerId, { op: 'capabilities', ...(singlePass?{mode:'single-pass'}:{}) }, false); }
      catch (cause) { serviceError = cause instanceof Error ? cause.message.slice(0, 300) : '无法检查本地视频运行器，请检查客户端与模型配置。'; }
    }
    // 握手失败不猜测模型缺项，也不继续向同一失效入口重复请求。
    const remote = capabilities && !this.deps.defaultMaterialUse ? await this.cloudAction(ownerId, { op: 'consent.get' }, false).catch(() => undefined) : undefined;
    const consent = this.consentView(store, remote);
    if (!this.deps.defaultMaterialUse && (consent.likeness !== store.consent.likeness || consent.voice !== store.consent.voice)) {
      store.consent = { ...consent, updatedAt: this.now() };
      await this.save(ownerId, store);
    }
    const configurationIssues: string[] = [];
    if (capabilities) {
      const providers = capabilities.providers as JsonRecord | undefined;
      if (!singlePass && !providers?.cosyvoice) configurationIssues.push('本人音色与口播尚未配置完整，请在大模型设置中核对地址、模型和密钥。');
      if (!singlePass && !capabilities.frameGeneration) configurationIssues.push('分镜确认图尚未配置完整，请在大模型设置中核对地址、模型和密钥。');
      if (!providers?.wan) configurationIssues.push('对口型视频尚未配置完整，请在大模型设置中核对 HappyWan 或当前所选服务的地址、模型和密钥。');
      if (!capabilities.mediaHost) configurationIssues.push('素材上传尚未就绪，请检查客户端与视频模型配置。');
    }
    if(singlePass && capabilities){
      const issue=capabilities.singleVideoError as {code?:unknown;message?:unknown}|undefined;
      if(issue && ['INVALID_HAPPYWAN_ENDPOINT','SINGLE_VIDEO_PROTOCOL_REQUIRED'].includes(String(issue.code)) && typeof issue.message==='string')configurationIssues.push(issue.message.slice(0,300));
      else if(capabilities.videoProtocol!=='dashscope-happywan')configurationIssues.push('请在大模型设置中选择支持整片生成的 HappyWan 模型。');
      else if(capabilities.singleVideoReady!==true)configurationIssues.push('视频模型尚未就绪，请检查配置或更新客户端。');
    }
    const configured = !serviceError && (this.deps.providerConfigured ? await this.deps.providerConfigured() : Boolean(capabilities && configurationIssues.length === 0));
    return { ...this.projectSelectionState(store), referenceAudioId: this.currentReferenceAudioId(store), configured, completeConfigured: !serviceError && (singlePass?capabilities?.singleVideoWorkflowVersion===1 && capabilities?.singleVideoReady===true && capabilities?.videoProtocol==='dashscope-happywan':capabilities?.completeWorkflowVersion===1 && Boolean((capabilities?.providers as JsonRecord|undefined)?.cosyvoice)) && Boolean((capabilities?.providers as JsonRecord|undefined)?.wan && capabilities?.mediaHost), serviceError, configurationIssues, videoRiskRequired: capabilities?.videoRiskRequired === true, referenceVideoSupported: capabilities?.referenceVideoSupported === true, models: capabilities?.models, warnings: capabilities?.warnings, voiceDeletionPending: remote?.voiceDeletionPending === true, consent, assets: store.assets.map(item => this.assetView(ownerId, item)), voice: store.voiceId ? { voiceId: store.voiceId, status: store.voiceStatus || 'pending', enrolled: store.voiceStatus === 'ready' } : null, project: this.projectView(this.currentProject(store)) };
  }
  private consentView(store: OwnerStore, remote?: JsonRecord): ReferenceVideoConsent {
    if (this.deps.defaultMaterialUse) return { likeness: true, voice: true, updatedAt: store.consent.updatedAt };
    const portrait = record(remote?.portrait || {}, 'portrait');
    const voice = record(remote?.voice || {}, 'voice');
    // 本地运行器明确撤回优先；页面侧撤回须显式重新同意，不能被尚未同步的旧状态覆盖。
    const granted = (kind: 'likeness' | 'voice', item: JsonRecord) => !store.consentRevoked?.[kind] && (typeof item.granted === 'boolean' ? item.granted : store.consent[kind]);
    return { likeness: granted('likeness', portrait), voice: granted('voice', voice), updatedAt: store.consent.updatedAt };
  }
  private async consent(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    // 旧页面请求不应再触发删除素材、修改历史镜头或云端音色删除。
    if (this.deps.defaultMaterialUse) return { consent: this.consentView(store), legacyControlIgnored: true };
    const kind = request.kind;
    if (kind !== 'likeness' && kind !== 'voice') fail('同意类型无效');
    const scope = kind === 'likeness' ? 'portrait' : 'voice';
    const granted = request.granted === true;
    if (!granted) {
      store.consentRevoked = { ...store.consentRevoked, [kind]: true };
      store.consent = { ...store.consent, [kind]: false, updatedAt: this.now() };
      if (kind === 'voice') {
        for (const asset of store.assets.filter(item => item.type.startsWith('audio/') || item.role === 'voiceSource')) {
          await fs.rm(path.join(this.ownerDirectory(ownerId), asset.relativePath), { force: true }); asset.status = 'failed';
        }
        store.voiceId = undefined; store.voiceStatus = undefined;
        for (const project of store.projects) for (const shot of project.shots) {
          shot.status = 'failed'; shot.audioAssetId = undefined; shot.audioPath = undefined; shot.audioPreviewUrl = undefined; shot.audioConfirmed = false;
        }
      }
      if (kind === 'likeness') for (const project of store.projects) for (const shot of project.shots) {
        shot.status = 'failed'; shot.frameAssetId = undefined; shot.framePath = undefined; shot.framePreviewUrl = undefined; shot.frameConfirmed = false;
      }
      await this.save(ownerId, store);
    }
    const remote = await this.cloudAction(ownerId, { op: 'consent.set', scope, granted, noticeVersion: text(request.noticeVersion || 'reference-video-v1', 'noticeVersion'), purpose: text(request.purpose || '数字人参考视频', 'purpose'), requestId: this.id() }, false);
    const item = record(remote.consent, 'consent');
    store.consentRevoked = { ...store.consentRevoked, [kind]: item.granted !== true };
    store.consent = { ...store.consent, [kind]: item.granted === true, updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : this.now() };
    await this.save(ownerId, store);
    return { consent: store.consent, voiceDeletionPending: remote.voiceDeletionPending === true, ...(typeof remote.warning === 'string' ? { warning: remote.warning } : {}) };
  }

  private async persistBytes(ownerId: string, store: OwnerStore, name: string, type: string, bytes: Buffer, scene?: string, metadata: { role?: string; sceneGroup?: string; isPrimary?: boolean } = {}): Promise<StoredAsset> { const isImage = IMAGE_TYPES.has(type), isAudio = AUDIO_TYPES.has(type), isVideo = VIDEO_TYPES.has(type); if (!isImage && !isAudio && !isVideo) fail('只允许受控图片或音频格式'); if (bytes.length > (isImage ? MAX_IMAGE_BYTES : isAudio ? MAX_AUDIO_BYTES : 200 * 1024 * 1024)) fail('媒体文件超过大小限制'); const assetId = this.id(); const relativePath = path.join('assets', assetId + extension(type)); const directory = path.join(this.ownerDirectory(ownerId), 'assets'); await fs.mkdir(directory, { recursive: true }); const target = path.join(this.ownerDirectory(ownerId), relativePath); const temporary = target + `.${this.id()}.tmp`; await fs.writeFile(temporary, bytes, { mode: 0o600 }); await fs.rename(temporary, target); const asset: StoredAsset = { id: assetId, name: name || assetId, type, size: bytes.length, ...(scene ? { scene } : {}), ...metadata, status: 'uploaded', previewUrl: undefined, relativePath, bytesSha256: createHash('sha256').update(bytes).digest('hex') }; const previousAudioId = store.referenceAudioId; store.assets.push(asset);
    if (this.deps.defaultMaterialUse && metadata.role === 'recording') store.referenceAudioId = asset.id;
    try { await this.save(ownerId, store); } catch (error) {
      store.assets = store.assets.filter(item => item.id !== asset.id); store.referenceAudioId = previousAudioId;
      await fs.rm(target, { force: true }).catch(() => {}); throw error;
    }
    if (metadata.role === 'recording') this.diagnostics.write('info', 'reference.voice.saved', { kind: 'assets.record', targetId: asset.id, outcome: 'success' });
    return asset; }
  private async assetViewWithContent(ownerId: string, store: OwnerStore, asset: StoredAsset): Promise<ReferenceVideoAsset> {
    // 撤回同意后保留失效索引，但不能再读取已清理的原文件或复用缓存预览。
    if (asset.status === 'failed') return { ...this.assetView(ownerId, asset), previewUrl: undefined };
    try {
      const bytes = await fs.readFile(path.join(this.ownerDirectory(ownerId), asset.relativePath));
      return { ...this.assetView(ownerId, asset), previewUrl: dataUrl(asset.type, bytes) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      asset.status = 'failed';
      await this.save(ownerId, store);
      this.diagnostics.write('warn', 'reference.asset.unavailable', { kind: 'asset.preview', outcome: 'failed', errorCode: 'REFERENCE_ASSET_MISSING' });
      return { ...this.assetView(ownerId, asset), previewUrl: undefined };
    }
  }
  private assetView(_ownerId: string, asset: StoredAsset): ReferenceVideoAsset {
    const { relativePath, bytesSha256, ...view } = asset;
    void relativePath; void bytesSha256;
    return view;
  }

  private async importAssets(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    this.assertReferencesEditable(store);
    const files = asArray(request.files);
    if (!files.length) fail('请选择参考图片');
    const references = store.assets.filter(item => IMAGE_TYPES.has(item.type) && (item.role === 'portrait' || item.role === 'background'));
    if (references.length + files.length > REFERENCE_IMAGE_MAX_COUNT) fail('人像与其他参考图合计最多 50 张，请先移除不用的图片');
    // 整批先校验再落盘，避免一个非法文件导致只导入一半。
    const pending = files.map(item => {
      const file = record(item, 'file'); const type = text(file.type, 'file.type');
      const role = file.role || request.role;
      if (role !== 'portrait' && role !== 'background') fail('参考图必须来自人像区或其他参考图区');
      if (!IMAGE_TYPES.has(type)) fail('参考图区仅支持 PNG、JPEG、WebP 图片');
      const bytes = decodeBase64(file.data);
      if (bytes.length > REFERENCE_IMAGE_MAX_BYTES) fail('单张参考图不能超过 30 MB');
      const sceneGroup = typeof file.sceneGroup === 'string' ? file.sceneGroup.trim() : typeof request.sceneGroup === 'string' ? request.sceneGroup.trim() : '';
      if (sceneGroup.length > 100) fail('场景组名称过长');
      return { name: String(file.name || 'reference'), type, bytes, role, sceneGroup: sceneGroup || undefined, isPrimary: role === 'portrait' && file.isPrimary === true };
    });
    const saved: ReferenceVideoAsset[] = [];
    for (const file of pending) saved.push(this.assetView(ownerId, await this.persistBytes(ownerId, store, file.name, file.type, file.bytes, file.sceneGroup, { role: file.role, sceneGroup: file.sceneGroup, isPrimary: file.isPrimary })));
    for (const project of store.projects) for (const shot of project.shots) this.invalidateShot(shot, 'frame');
    await this.save(ownerId, store);
    return { assets: store.assets.map(item => this.assetView(ownerId, item)), imported: saved, project: this.projectView(this.currentProject(store)) };
  }

  private async importMedia(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const kind = request.kind as ReferenceImportKind;
    if (kind !== 'voiceSource' && kind !== 'referenceVideo') fail('本地导入用途无效');
    const store = await this.load(ownerId); this.assertReferencesEditable(store);
    if (!this.deps.media) throw Object.assign(new Error('当前入口不支持本地文件导入，请使用桌面客户端。'), {code:'MEDIA_IMPORT_UNAVAILABLE'});
    const sources = await this.deps.media.choose(kind); await this.deps.assertCurrent?.();
    if (!sources?.length) return {canceled:true};
    if (kind === 'voiceSource' && sources.length !== 1) fail('每次请选择一个声音源文件');
    const existing = store.assets.filter(item => item.role === 'referenceVideo' && item.status !== 'failed');
    if (kind === 'referenceVideo' && sources.length + existing.length > 10) throw Object.assign(new Error('参考视频最多 10 段。'), {code:'REFERENCE_VIDEO_LIMIT'});
    const directory = this.ownerDirectory(ownerId); await fs.mkdir(path.join(directory,'assets'),{recursive:true});
    const staged: StoredAsset[] = [], targets: string[] = [];
    const previousAudioId = store.referenceAudioId;
    try {
      for (const source of sources) {
        const id = this.id(); const relativePath = path.join('assets',id + (kind === 'voiceSource' ? path.extname(source).toLowerCase() : '.mp4'));
        const target = path.join(directory,relativePath); targets.push(target);
        const info = await this.deps.media.prepare(source,target,kind); await this.deps.assertCurrent?.();
        const bytes = await fs.readFile(target);
        if (!bytes.length || bytes.length > 200*1024*1024) throw Object.assign(new Error('本地媒体超过 200 MB。'), {code:'MEDIA_FILE_INVALID'});
        const directAudio = this.deps.defaultMaterialUse === true && kind === 'voiceSource' && (REFERENCE_AUDIO_MIME_TYPES as readonly string[]).includes(info.type) && info.durationMs >= 2000 && info.durationMs <= 45000 && bytes.length <= REFERENCE_AUDIO_MAX_BYTES;
        staged.push({id, name:path.basename(source), ...info, size:bytes.length, role:directAudio ? 'recording' : kind, status:'local', relativePath, bytesSha256:createHash('sha256').update(bytes).digest('hex')});
        if (kind === 'referenceVideo') validateReferenceVideoBatch([...existing,...staged]);
      }
      store.assets.push(...staged);
      const recording = staged.filter(asset => asset.role === 'recording').at(-1);
      if (recording) store.referenceAudioId = recording.id;
      if (kind === 'referenceVideo') for (const project of store.projects) for (const shot of project.shots) this.invalidateShot(shot,'video');
      await this.save(ownerId,store);
      if (recording) this.diagnostics.write('info', 'reference.voice.saved', { kind: 'assets.media.import', targetId: recording.id, outcome: 'success' });
      return {assets:store.assets.map(item => this.assetView(ownerId,item)), imported:staged.map(item => this.assetView(ownerId,item)), project:this.projectView(this.currentProject(store))};
    } catch (error) {
      store.assets = store.assets.filter(item => !staged.includes(item)); store.referenceAudioId = previousAudioId;
      // 仅清理本次在账号目录生成的文件，不触碰用户选择的原始素材。
      for (const target of targets) await fs.rm(target,{force:true}).catch(() => {});
      throw error;
    }
  }

  private async extractVoice(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId); this.assertReferencesEditable(store);
    const source = store.assets.find(item => item.id === request.assetId && item.role === 'voiceSource' && item.status !== 'failed');
    if (!source) throw Object.assign(new Error('声音源不存在或不属于当前账号。'),{code:'ASSET_NOT_FOUND'});
    const range = validateVoiceRange(source.durationMs || 0,request.startMs,request.endMs,this.deps.defaultMaterialUse === true);
    if (!this.deps.media) throw Object.assign(new Error('本地音轨提取工具尚未就绪。'),{code:'MEDIA_IMPORT_UNAVAILABLE'});
    const sourcePath = path.resolve(this.ownerDirectory(ownerId),source.relativePath);
    if (!isInside(this.ownerDirectory(ownerId),sourcePath)) fail('声音源位置无效');
    const id = this.id(), relativePath = path.join('assets',id+'.wav'), target = path.join(this.ownerDirectory(ownerId),relativePath);
    const previousAudioId = store.referenceAudioId;
    try {
      const info = await this.deps.media.extractVoice(sourcePath,target,range.startMs,range.endMs,this.deps.defaultMaterialUse === true); await this.deps.assertCurrent?.();
      const bytes = await fs.readFile(target);
      if (bytes.length > 2*1024*1024 || info.type !== 'audio/wav') fail('提取结果不是受控 WAV 录样');
      const asset: StoredAsset = {id,name:'导入声音录样.wav',...info,size:bytes.length,role:'recording',isPrimary:true,status:'local',relativePath,bytesSha256:createHash('sha256').update(bytes).digest('hex')};
      store.assets.push(asset);
      if (this.deps.defaultMaterialUse) store.referenceAudioId = asset.id;
      await this.save(ownerId,store);
      this.diagnostics.write('info', 'reference.voice.saved', { kind: 'assets.voice.extract', targetId: asset.id, outcome: 'success' });
      return {asset:this.assetView(ownerId,asset),assets:store.assets.map(item => this.assetView(ownerId,item))};
    } catch (error) {
      store.assets = store.assets.filter(item => item.id !== id); store.referenceAudioId = previousAudioId; await fs.rm(target,{force:true}).catch(() => {}); throw error;
    }
  }

  private assertReferencesEditable(store: OwnerStore): void {
    if (store.projects.some(project => project.shots.some(shot => shot.status === 'queued' || shot.status === 'processing'))) fail('视频任务处理中，请完成后再修改本机素材');
  }

  private invalidateShot(shot: StoredShot, scope: 'all' | 'audio' | 'frame' | 'video'): void {
    shot.videoAssetId = undefined; shot.videoPath = undefined; shot.videoPreviewUrl = undefined; shot.cloudShotId = undefined; shot.status = 'draft';
    if (scope === 'all' || scope === 'audio') { shot.audioConfirmed = false; shot.audioAssetId = undefined; shot.audioPath = undefined; shot.audioPreviewUrl = undefined; }
    if (scope === 'all' || scope === 'frame') { shot.frameConfirmed = false; shot.frameAssetId = undefined; shot.framePath = undefined; shot.framePreviewUrl = undefined; }
  }

  private async removeAsset(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId); this.assertReferencesEditable(store);
    const asset = store.assets.find(item => item.id === text(request.assetId, 'assetId'));
    if (!asset || !['portrait', 'background', 'voiceSource', 'referenceVideo', 'recording'].includes(asset.role || '')) fail('只能移除当前账号的导入素材或本机录样');
    const target = path.resolve(this.ownerDirectory(ownerId), asset.relativePath);
    if (!isInside(this.ownerDirectory(ownerId), target)) fail('素材位置无效');
    await fs.rm(target, { force: true }); store.assets = store.assets.filter(item => item.id !== asset.id);
    store.referenceAudioId = this.currentReferenceAudioId(store);
    if (asset.role !== 'voiceSource' && asset.role !== 'recording') for (const project of store.projects) for (const shot of project.shots) this.invalidateShot(shot, asset.role === 'referenceVideo' ? 'video' : 'frame');
    await this.save(ownerId, store);
    return { assets: store.assets.map(item => this.assetView(ownerId, item)), project: this.projectView(this.currentProject(store)) };
  }

  private async recordAsset(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const store = await this.load(ownerId); const asset = await this.persistBytes(ownerId, store, 'recording.wav', text(request.mimeType, 'mimeType'), decodeBase64(request.data), undefined, { role: 'recording', isPrimary: true }); return { asset: this.assetView(ownerId, asset) }; }

  private async voiceEnroll(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    const asset = store.assets.find(item => item.id === request.assetId && item.type === 'audio/wav' && item.role === 'recording' && item.status !== 'failed');
    if (!asset) fail('音频素材不存在或已失效，请重新录音');
    // 先确认录音仍在磁盘上，再预留收费请求，避免无效录音占用 requestId。
    const sample = await this.assetViewWithContent(ownerId, store, asset);
    if (sample.status === 'failed' || !sample.previewUrl) fail('录音文件已失效，请重新录音后再登记音色');
    const requestId = this.paidRequestId(request);
    this.beginPaid(store, 'voice.enroll', requestId, request);
    const remote = await this.cloudAction(ownerId, { op: 'voice.enroll', audio: sample.previewUrl, model: request.model, requestId, costConfirmed: request.costConfirmed }, true);
    store.voiceId = text(remote.voiceId, 'voiceId');
    store.voiceStatus = remote.status === 'ready' || remote.status === 'OK' ? 'ready' : remote.status === 'failed' || remote.status === 'UNDEPLOYED' ? 'failed' : 'pending';
    this.finishPaid(store, 'voice.enroll', requestId);
    await this.save(ownerId, store);
    return { voice: { voiceId: store.voiceId, status: store.voiceStatus }, ...(typeof remote.warning === 'string' ? { warning: remote.warning } : {}) };
  }
  private async voiceBinding(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    if (!this.consentView(store).voice) throw Object.assign(new Error('请先同意本人音色使用'), { code: 'CONSENT_REQUIRED' });
    const voiceId = text(store.voiceId, 'voiceId');
    if (request.op === 'voice.recover' && request.voiceId !== voiceId) throw Object.assign(new Error('当前音色已变更，请重新检查并确认'), { code: 'VOICE_STATE_CHANGED' });
    const remote = await this.cloudAction(ownerId, { op: request.op, voiceId, ...(request.op === 'voice.recover' ? { confirmed: request.confirmed, previousProfileId: request.previousProfileId, candidateProfileId: request.candidateProfileId } : {}) }, false);
    await this.deps.assertCurrent?.();
    if (!this.consentView(store).voice || store.voiceId !== voiceId) throw Object.assign(new Error('音色或用途同意已变更，请刷新页面'), { code: 'VOICE_STATE_CHANGED' });
    if (request.op === 'voice.binding') return remote;
    if (remote.voiceId !== voiceId || !['pending', 'ready', 'failed'].includes(String(remote.status))) throw Object.assign(new Error('音色恢复返回无效状态'), { code: 'VOICE_STATUS_UNKNOWN' });
    store.voiceStatus = remote.status as OwnerStore['voiceStatus'];
    await this.save(ownerId, store);
    return { voice: { voiceId, status: store.voiceStatus } };
  }
  private async voiceStatus(ownerId: string): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    if (!this.consentView(store).voice) throw Object.assign(new Error('请先同意本人音色使用'), { code: 'CONSENT_REQUIRED' });
    const voiceId = text(store.voiceId, 'voiceId');
    const remote = await this.cloudAction(ownerId, { op: 'voice.status', voiceId }, false);
    await this.deps.assertCurrent?.();
    if (!this.consentView(store).voice || store.voiceId !== voiceId) throw Object.assign(new Error('音色或用途同意已变更，请刷新页面'), { code: 'VOICE_STATE_CHANGED' });
    if (remote.status !== 'pending' && remote.status !== 'ready' && remote.status !== 'failed') throw Object.assign(new Error('音色状态查询返回无效状态'), { code: 'VOICE_STATUS_UNKNOWN' });
    store.voiceStatus = remote.status; await this.save(ownerId, store);
    return { voice: { voiceId, status: store.voiceStatus } };
  }
  private async voicePreview(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const store = await this.load(ownerId); const voiceId = text(request.voiceId || store.voiceId, 'voiceId'); const remote = await this.cloudAction(ownerId, { op: 'voice.preview', voiceId, text: text(request.text || '你好，这是本人出镜试音。', 'text'), requestId: request.requestId || this.id(), costConfirmed: request.costConfirmed }, true); return { asset: await this.materializeCloudAsset(ownerId, store, remote.content || remote.asset || remote.assetId, 'audio/wav') }; }

  private publicCompletePlan(plan: PreparedCompletePlan): ReferenceCompletePlan {
    return {...(plan.narrationTiming?{narrationTiming:{...plan.narrationTiming}}:{}),mode:plan.mode,storyboardCount:plan.storyboardCount,promptPreview:plan.promptPreview,nativeSubtitleVersion:plan.nativeSubtitleVersion,nativeSubtitleKeywords:plan.nativeSubtitleKeywords?.slice(),id:plan.id,settings:plan.settings,segmentCount:plan.segmentCount,maxPaidOperations:plan.maxPaidOperations,frameMode:plan.frameMode,warnings:plan.warnings};
  }
  private completeSourceFingerprint(store: OwnerStore, project: StoredProject, singlePass=false): string {
    return createHash('sha256').update(JSON.stringify({...(singlePass && project.planned?.nativeSubtitleVersion===1 ? {nativeSubtitlePlan:{settings:project.planned.settings,prompt:project.planned.prompt}} : {}),...(singlePass && typeof project.dialogueText==='string' ? {dialogueText:project.dialogueText} : {}),voiceId:singlePass?undefined:store.voiceId,text:project.shots.map(s=>singlePass?[s.audioText||s.dialogue||'',s.scene,s.title]:s.audioText||s.dialogue||''),assets:store.assets.filter(a=>(singlePass?['portrait','background','referenceVideo','recording']:['portrait','background','referenceVideo']).includes(a.role||'')).map(a=>[a.id,a.bytesSha256,a.role,a.isPrimary,a.status])})).digest('hex');
  }
  private completeAsset(ownerId: string, asset: StoredAsset): CompleteAsset {
    const file=path.resolve(this.ownerDirectory(ownerId),asset.relativePath);if(!isInside(this.ownerDirectory(ownerId),file))fail('参考素材位置无效');
    return {id:asset.id,path:file,sha256:asset.bytesSha256,mimeType:asset.type};
  }
  private async completeAssetData(ownerId:string,asset:CompleteAsset):Promise<string>{
    if(!isInside(this.ownerDirectory(ownerId),asset.path)||(await fs.lstat(asset.path)).isSymbolicLink())fail('项目素材位置无效');
    const info=await fs.lstat(asset.path);if(!info.isFile()||!info.size||!isInside(await fs.realpath(this.ownerDirectory(ownerId)),await fs.realpath(asset.path)))fail('项目素材文件无效');
    const bytes=await fs.readFile(asset.path);if(createHash('sha256').update(bytes).digest('hex')!==asset.sha256)fail('项目参考素材已改变，请重新规划，未自动替换素材');
    return dataUrl(asset.mimeType==='audio/x-wav'?'audio/wav':asset.mimeType,bytes);
  }
  private async planComplete(ownerId:string,request:ReferenceVideoRequest):Promise<JsonRecord>{
    const {store,project}=await this.project(ownerId,request.projectId);
    if(project.dialogueText!==undefined && request.mode!=='single-pass')fail('编辑后的完整台词仅支持单次整片生成，不会回退到原分镜');
    if(project.complete?.status==='running')fail('整片任务已在运行，请勿重复规划');
    if(project.complete && Object.values(project.complete.requests).some(r=>!r.response))fail('当前项目存在结果未确认的收费请求，请先核查并恢复原任务，不能绕过未知状态重新规划');
    if(request.mode==='single-pass' && project.complete) throw Object.assign(new Error('本项目已有生成任务，请新建任务后制作；原视频和费用记录不会覆盖'), {code:'PROJECT_ALREADY_STARTED'});
    this.assertReferencesEditable(store);
    if(!this.consentView(store).likeness||!this.consentView(store).voice)fail('请先完成肖像和声音授权');
    if(request.mode==='single-pass'){
      const capabilities=await this.cloudAction(ownerId,{op:'capabilities',mode:'single-pass'},false);
      if(capabilities.singleVideoWorkflowVersion!==1 || !(capabilities.providers as JsonRecord)?.wan || !capabilities.mediaHost)fail('当前运行器未就绪，或视频配置不可用；未提交收费请求');
      const profiles=capabilities.profileIds as JsonRecord|undefined;
      const portraits=store.assets.filter(a=>a.role==='portrait'&&a.status!=='failed').sort((a,b)=>Number(b.isPrimary===true)-Number(a.isPrimary===true));
      const backgrounds=store.assets.filter(a=>a.role==='background'&&a.status!=='failed');
      const references=store.assets.filter(a=>a.role==='referenceVideo'&&a.status!=='failed');validateReferenceVideoBatch(references);
      const recording=store.assets.find(a=>a.id===request.referenceAudioId && a.role==='recording' && a.status!=='failed');
      if(!recording || !(REFERENCE_AUDIO_MIME_TYPES as readonly string[]).includes(recording.type))fail('请选择本地MP3或WAV参考声音，无需登记TTS音色');
      if(portraits.length+backgrounds.length>50)fail('整片参考图最多50张');
      const plan=createSingleVideoPlan({id:this.id(),sourceShots:typeof project.dialogueText==='string'?[{text:project.dialogueText}]:project.shots.map(s=>({text:s.audioText||s.dialogue||''})),settings:request.settings,
        bindings:{videoProtocol:String(capabilities.videoProtocol||''),videoProfileId:typeof profiles?.video==='string'?profiles.video:undefined,videoModel:typeof (capabilities.models as JsonRecord|undefined)?.video==='string'?String((capabilities.models as JsonRecord).video):''},
        portraits:portraits.map(a=>this.completeAsset(ownerId,a)),backgrounds:backgrounds.map(a=>this.completeAsset(ownerId,a)),referenceVideos:references.map(a=>this.completeAsset(ownerId,a)),referenceAudio:this.completeAsset(ownerId,recording)});
      await this.cloudAction(ownerId,{op:'workflow.check',mode:'single-pass',videoProfileId:plan.bindings.videoProfileId},false);
      for(const asset of [...plan.portraits,...plan.backgrounds,...plan.referenceVideos,plan.referenceAudio!])await this.completeAssetData(ownerId,asset);
      const duration=await (this.deps.completeMedia?.measureAudio||probeReferenceAudioDuration)(plan.referenceAudio!.path);
      if(!Number.isFinite(duration)||duration<2||duration>45 || (recording.size||0)>REFERENCE_AUDIO_MAX_BYTES)fail('原生参考声音必须为2～45秒、15MB以内的MP3或WAV，请重新选择片段');
      project.planned=plan;project.planFingerprint=this.completeSourceFingerprint(store,project,true);await this.save(ownerId,store);
      return {plan:this.publicCompletePlan(plan),project:this.projectView(project)};
    }
    if(!store.voiceId)fail('请先登记本人音色');
    if(store.voiceStatus!=='ready')await this.voiceStatus(ownerId);
    if(store.voiceStatus!=='ready')fail('本人音色尚未就绪');
    const capabilities=await this.cloudAction(ownerId,{op:'capabilities'},false);
    if(capabilities.completeWorkflowVersion!==1)fail('当前运行器尚未适配完整口播任务，请升级；未提交收费请求');
    const providers=capabilities.providers as JsonRecord|undefined;
    if(!providers?.cosyvoice||!providers.wan||!capabilities.mediaHost)fail('请先配置可用的音色、视频与本地素材输入能力');
    const portraits=store.assets.filter(a=>a.role==='portrait'&&a.status!=='failed').sort((a,b)=>Number(b.isPrimary===true)-Number(a.isPrimary===true));
    const backgrounds=store.assets.filter(a=>a.role==='background'&&a.status!=='failed');
    if(backgrounds.length){
      if(capabilities.frameProtocol!=='dashscope-image'||!capabilities.frameGeneration)fail('使用背景参考制作唯一母版需要已适配的图像模型，未静默忽略背景');
      const limit=Number(capabilities.frameMaxImages)||3;if(portraits.length+backgrounds.length>limit)fail('母版参考图超过当前模型上限，请明确选择后重试');
    }
    const references=store.assets.filter(a=>a.role==='referenceVideo'&&a.status!=='failed');validateReferenceVideoBatch(references);
    const profiles=capabilities.profileIds as JsonRecord|undefined;
    const plan=createCompletePlan({id:this.id(),sourceShots:project.shots.filter(s=>(s.audioText||s.dialogue||'').trim()).map(s=>({text:s.audioText||s.dialogue||''})),settings:request.settings,voiceId:store.voiceId,
      bindings:{videoProtocol:String(capabilities.videoProtocol||''),...(typeof profiles?.video==='string'?{videoProfileId:profiles.video}:{}),...(typeof profiles?.frame==='string'?{frameProfileId:profiles.frame}:{})},
      portraits:portraits.map(a=>this.completeAsset(ownerId,a)),backgrounds:backgrounds.map(a=>this.completeAsset(ownerId,a)),referenceVideos:references.map(a=>this.completeAsset(ownerId,a))});
    // 规划只读校验真实文件，费用确认前发现丢失或被替换的素材。
    for(const asset of [...plan.portraits,...plan.backgrounds,...plan.referenceVideos])await this.completeAssetData(ownerId,asset);
    project.planned=plan;project.planFingerprint=this.completeSourceFingerprint(store,project);await this.save(ownerId,store);
    return {plan:this.publicCompletePlan(plan),project:this.projectView(project)};
  }
  private async startComplete(ownerId:string,request:ReferenceVideoRequest):Promise<JsonRecord>{
    const {store,project}=await this.project(ownerId,request.projectId);
    if(project.complete?.status==='running')return {project:this.projectView(project)};
    const plan=project.planned;if(!plan||request.planId!==plan.id)fail('整片计划已变化，请重新检查和确认');
    if(plan.mode==='single-pass' && project.complete && project.complete.id!==plan.id) throw Object.assign(new Error('本项目已有生成任务，请新建任务后制作；不会覆盖旧结果'), {code:'PROJECT_ALREADY_STARTED'});
    if(request.costConfirmed!==true||request.maxPaidOperations!==plan.maxPaidOperations)fail('必须一次明确确认整片费用与调用次数上限');
    if(plan.bindings.videoProtocol==='dashscope-happywan'&&request.riskConfirmed!==true)fail('请确认HappyWan非严格对口型的限制，未提交生成');
    if(project.planFingerprint!==this.completeSourceFingerprint(store,project,plan.mode==='single-pass'))fail('台词、音色或参考素材已变化，请重新规划，不会使用旧授权');
    if(project.complete?.id===plan.id)return {project:this.projectView(project)};
    project.complete=plan.mode==='single-pass'?startSingleVideoWork(plan,plan.id):startCompleteWork(plan,plan.id);project.complete.sourceFingerprint=project.planFingerprint;await this.save(ownerId,store);return {project:this.projectView(project)};
  }
  private async pauseComplete(ownerId:string,request:ReferenceVideoRequest):Promise<JsonRecord>{
    const {store,project}=await this.project(ownerId,request.projectId);const task=project.complete;
    if(task?.status==='running'){task.status='paused';task.message='任务已暂停，已提交的供应商任务仍可能继续；恢复只核查原任务或继续未执行步骤。';await this.save(ownerId,store);}return {project:this.projectView(project)};
  }
  private async resumeComplete(ownerId:string,request:ReferenceVideoRequest):Promise<JsonRecord>{
    const {store,project}=await this.project(ownerId,request.projectId);const task=project.complete;
    if(!task||!task.resumable)fail('当前任务不能恢复；已确认失败的付费生成不会自动重新提交');
    task.status='running';task.message=undefined;await this.save(ownerId,store);return {project:this.projectView(project)};
  }
  private async advanceComplete(ownerId:string,request:ReferenceVideoRequest):Promise<JsonRecord>{
    const {store,project}=await this.project(ownerId,request.projectId);const task=project.complete;if(!task)fail('项目没有整片任务');
    if(task.plan.mode==='single-pass'){
      if(request.op==='project.recover')fail('单次整片仅核查原请求，不支持按镜补做或扩大收费授权');
      const checkInputs=async()=>{
        await this.deps.assertCurrent?.();
        if(!this.consentView(store).likeness||!this.consentView(store).voice)fail('肖像或声音授权已撤回');
        if(task.sourceFingerprint!==this.completeSourceFingerprint(store,project,true))fail('原台词或参考素材已改变，请恢复原输入；不会换输入重发');
        await this.cloudAction(ownerId,{op:'workflow.check',mode:'single-pass',videoProfileId:task.plan.bindings.videoProfileId},false);
        for(const asset of [...task.plan.portraits,...task.plan.backgrounds,...task.plan.referenceVideos,task.plan.referenceAudio!])await this.completeAssetData(ownerId,asset);
      };
      await advanceSingleVideoWork(task,{save:()=>this.save(ownerId,store),assertCurrent:async()=>{await this.deps.assertCurrent?.();if(!this.consentView(store).likeness||!this.consentView(store).voice)fail('本人使用授权已撤回');},
        checkInputs,beforePaid:checkInputs,readAsset:asset=>this.completeAssetData(ownerId,asset),cloud:request=>this.cloudAction(ownerId,{...request,mode:'single-pass'},request.op==='shot.submit'),
        materialize:async(assetId)=>{const remote=await this.cloudAction(ownerId,{op:'asset.get',assetId,mode:'single-pass'},false);const material=await this.materializeCloudAsset(ownerId,store,remote.content,'video/mp4');const saved=store.assets.find(a=>a.id===material.id);if(saved)delete saved.previewUrl;return {path:material.path,assetId:material.id};},
        finalize:async raw=>{await this.completeArtifact(ownerId,raw,'原视频');return {outputPath:raw,warning:'保留模型原生音轨；画面字幕与口播请人工核对。无真实时间戳，未伪造SRT。'};}});
      return {project:this.projectView(project)};
    }
    const directory=path.join(this.ownerDirectory(ownerId),'complete',task.id);
    const media=this.deps.completeMedia;
    const dependencies:CompleteDependencies={
      save:()=>this.save(ownerId,store),
      assertCurrent:async()=>{await this.deps.assertCurrent?.();if(!this.consentView(store).likeness||!this.consentView(store).voice)fail('肖像或音色授权已撤回，整片任务停止');},
      beforePaid:async()=>{
        if(store.voiceId!==task.plan.voiceId || task.sourceFingerprint && task.sourceFingerprint!==this.completeSourceFingerprint(store,project))fail('开始时的台词、音色或参考素材已改变；不会自动改绑或使用旧授权提交新输入，请恢复原输入或重新规划');
        await this.cloudAction(ownerId,{op:'workflow.check',voiceId:task.plan.voiceId,videoProfileId:task.plan.bindings.videoProfileId,frameProfileId:task.plan.bindings.frameProfileId,frameRequired:task.plan.frameMode==='generated'},false);
      },
      preflight:async()=>{await dependencies.beforePaid?.();await (media?.preflight||preflightReferenceCompleteMedia)();for(const asset of [...task.plan.portraits,...task.plan.backgrounds,...task.plan.referenceVideos])await this.completeAssetData(ownerId,asset);},
      cloud:request=>this.cloudAction(ownerId,request,['shot.audio','shot.frame','shot.submit'].includes(String(request.op))),
      measureAudio:media?.measureAudio||probeReferenceAudioDuration,
      materialize:async(assetId,kind)=>{
        const work=task as CompleteWork & {localAssets?:Record<string,{path:string;assetId:string}>};work.localAssets ||= {};
        const cached=work.localAssets[assetId];if(cached)try{const st=await fs.lstat(cached.path);if(isInside(this.ownerDirectory(ownerId),cached.path)&&st.isFile()&&!st.isSymbolicLink()&&st.size)return cached;}catch{/* 仅重新读取已生成素材，不重新付费生成。 */}
        const material=await this.materializeCloudAsset(ownerId,store,assetId,kind==='audio'?'audio/wav':kind==='video'?'video/mp4':'image/png');
        const stored=store.assets.find(a=>a.id===material.id);if(stored)delete stored.previewUrl;const saved={path:material.path,assetId:material.id};work.localAssets[assetId]=saved;await this.save(ownerId,store);return saved;
      },
      readImages:work=>Promise.all([...work.plan.portraits,...work.plan.backgrounds].map(a=>this.completeAssetData(ownerId,a))),
      readVideos:work=>Promise.all(work.plan.referenceVideos.map(a=>this.completeAssetData(ownerId,a))),
      prepareMaster:async(work,generatedAssetId)=>{
        await fs.mkdir(directory,{recursive:true});const master=path.join(directory,'master.png');
        try{const st=await fs.lstat(master);if(!st.isFile()||st.isSymbolicLink()||!st.size)throw Error('invalid master');}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;let source=work.plan.portraits[0].path;
          if(generatedAssetId)source=(await dependencies.materialize(generatedAssetId,'frame')).path;else await this.completeAssetData(ownerId,work.plan.portraits[0]);
          await (media?.prepareFrame||prepareReferenceMasterFrame)(source,master,work.settings.aspectRatio as '9:16'|'16:9');}
        return dataUrl('image/png',await fs.readFile(master));
      },
      render:async(segments,captions,settings)=>{
        // 丢失的本机副本只从已有资产恢复，不让路径失效触发重新生成。
        for(const segment of segments){segment.audioPath=(await dependencies.materialize(text(segment.audioAssetId,'音频资产'),'audio')).path;segment.videoPath=(await dependencies.materialize(text(segment.videoAssetId,'视频资产'),'video')).path;}
        await this.save(ownerId,store);
        await fs.mkdir(directory,{recursive:true});const outputPath=path.join(directory,'complete.mp4'),subtitlePath=path.join(directory,'complete.srt');
        await this.deps.exportVideo(segments.map(s=>({type:'talk' as const,videoPath:s.videoPath,audioPath:s.audioPath})),outputPath,{aspectRatio:settings.aspectRatio as '9:16'|'16:9',strictAudio:true,subtitles:captions});
        const stat=await fs.lstat(outputPath);if(!stat.isFile()||stat.isSymbolicLink()||!stat.size)fail('本地合成未产生有效完整视频');
        await fs.writeFile(subtitlePath,buildReferenceSrt(captions),'utf8');return {outputPath,subtitlePath};
      },
    };
    if(request.op==='project.recover')await recoverCompleteVideo(task,dependencies,request);else await advanceCompleteWork(task,dependencies);return {project:this.projectView(project)};
  }

  private async historyList(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const items = await this.deps.listHistory(ownerId, typeof request.search === 'string' ? request.search : undefined); return { items: items.map(item => ({ ...item, snapshots: asArray(item.snapshots || item.versions) })) }; }
  private currentProject(store: OwnerStore): StoredProject | undefined {
    return store.projects.find(project => project.id === store.activeProjectId);
  }
  private projectSelectionState(store: OwnerStore): JsonRecord {
    return { activeProjectId: store.activeProjectId ?? null,
      hasRunningTask: store.projects.some(project => project.complete?.status === 'running'),
      hasUnconfirmedRequest: Object.values(store.paidRequests || {}).some(item => item.status === 'pending') ||
        store.projects.some(project => project.complete && Object.values(project.complete.requests).some(item => !item.response)) };
  }
  private async newProjectContext(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId), state = this.projectSelectionState(store);
    if ((state.hasRunningTask || state.hasUnconfirmedRequest) && request.acknowledgeActiveTasks !== true)
      throw Object.assign(new Error('仍有运行中或结果未确认的任务；新建不会取消供应商任务，请确认保留后再切换'), {code:'ACTIVE_TASK_ACKNOWLEDGEMENT_REQUIRED'});
    store.activeProjectId = null; await this.save(ownerId, store);
    return {project:null, ...this.projectSelectionState(store)};
  }
  private async listProjects(ownerId: string): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    const projects = store.projects.slice().reverse().map(project => {
      const view = this.projectView(project)!;
      return {id:view.id,title:view.title,source:view.source,task:view.task,generatedVideoCount:view.generatedVideoCount};
    });
    return {projects, ...this.projectSelectionState(store)};
  }
  private async selectProject(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const id = text(request.projectId, 'projectId');
    const {store, project} = await this.project(ownerId, id);
    store.activeProjectId = project.id; await this.save(ownerId, store);
    return {project:this.projectView(project), ...this.projectSelectionState(store)};
  }

  private async createProject(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const store = await this.load(ownerId);
    if (!this.consentView(store).likeness || !this.consentView(store).voice) fail('请先完成肖像和声音双重同意');
    const sourceKind = request.source || 'history';
    if (sourceKind !== 'text' && sourceKind !== 'history') fail('脚本来源无效');
    let scriptId = '', snapshotId: string | undefined, title = '自备口播', sourceShots: unknown[];
    if (sourceKind === 'text') {
      const content = text(request.content, '粘贴内容');
      if (content.length > 10000) fail('粘贴内容最多 10000 字');
      const paragraphs = content.split(String.fromCharCode(10)).map(item => item.trim()).filter(Boolean);
      sourceShots = [];
      // 不调用模型改写：每段一镜，过长段落按 300 个字符拆开，台词原字保留。
      for (const paragraph of paragraphs) { const chars = Array.from(paragraph); for (let index = 0; index < chars.length; index += 300) sourceShots.push({ audioContent: chars.slice(index, index + 300).join('') }); }
    } else {
      scriptId = text(request.scriptId, 'scriptId');
      const history = await this.deps.getHistory(ownerId, scriptId);
      if (!history) fail('历史脚本不存在或无权访问');
      snapshotId = typeof request.snapshotId === 'string' && request.snapshotId ? request.snapshotId : undefined;
      const snapshot = snapshotId ? asArray(history.snapshots || history.versions).find(item => record(item, 'snapshot').id === snapshotId) : undefined;
      if (snapshotId && !snapshot) fail('指定历史快照不存在，请重新选择');
      const source = record(snapshot ? (record(snapshot, 'snapshot').parsedStructure || snapshot) : history.parsedStructure || history, 'history');
      sourceShots = asArray(source.shots); title = String(history.title || scriptId);
    }
    if (!sourceShots.length || sourceShots.length > 200 || !sourceShots.some(item => typeof record(item, 'shot').audioContent === 'string' && String(record(item, 'shot').audioContent).trim())) fail('选中的内容没有可用台词，或分镜数量超过 200');
    const shots: StoredShot[] = sourceShots.map((item, index) => { const shot = record(item, 'shot'); return { id: this.id(), shotNumber: Number(shot.shotNumber || index + 1), title: typeof shot.title === 'string' ? shot.title : '第 ' + (index + 1) + ' 镜', scene: typeof shot.scene === 'string' ? shot.scene : undefined, scriptId, snapshotId, storyboardId: snapshotId, status: 'draft', audioText: typeof shot.audioContent === 'string' ? shot.audioContent : undefined }; });
    const project: StoredProject = { id: this.id(), ownerId, source: sourceKind, title: typeof request.title === 'string' && request.title.trim() ? request.title.trim().slice(0, 200) : title, scriptId, ...(snapshotId ? { snapshotId } : {}), shots, consent: { ...store.consent } };
    store.projects.push(project); store.activeProjectId = project.id; await this.save(ownerId, store); return { project: this.projectView(project) };
  }

  private projectView(project?: StoredProject): ReferenceVideoProject | null {
    if (!project) return null;
    return { id: project.id, title: project.title, scriptId: project.scriptId, source: project.source || 'history', ...(project.snapshotId ? { snapshotId: project.snapshotId } : {}), ...(typeof project.dialogueText==='string'?{dialogueText:project.dialogueText}:{}), shots: project.shots.map(shot => this.publicShot(shot)), generatedVideoCount:project.complete?project.complete.segments.filter(s=>s.videoPath).length:project.shots.filter(s=>s.videoPath).length, ...(project.complete ? {settings:project.complete.settings,task:publicCompleteTask(project.complete),completeReady:project.complete.status==='succeeded' && Boolean(project.complete.outputPath)} : {}), ...(project.planned ? {plan:this.publicCompletePlan(project.planned)} : {}) };
  }

  private async project(ownerId: string, projectId?: unknown): Promise<{ store: OwnerStore; project: StoredProject }> { const store = await this.load(ownerId); const id = typeof projectId === 'string' && projectId ? projectId : store.activeProjectId; const project = store.projects.find(item => item.id === id); if (!project) fail('当前账号没有可用项目'); return { store, project }; }
  private async updateProjectDialogue(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const {store,project} = await this.project(ownerId,text(request.projectId,'projectId'));
    if(project.complete || project.shots.some(shot=> shot.cloudShotId || shot.videoPath || shot.status==='queued' || shot.status==='processing')) fail('已提交任务的台词不能修改，请新建任务后编辑；原视频和请求保持不变');
    const dialogueText = text(request.dialogueText,'完整台词');
    if(dialogueText.length > 10000) fail('完整台词最多10000字');
    if(project.dialogueText===dialogueText) return {project:this.projectView(project)};
    // 独立保存人工全文，不改工作台原稿、分镜来源和素材；旧计划必须重新规划和授权。
    project.dialogueText=dialogueText;delete project.planned;delete project.planFingerprint;
    await this.save(ownerId,store);return {project:this.projectView(project)};
  }

  private async updateShot(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (shot.status === 'queued' || shot.status === 'processing') fail('任务处理中，请完成后再编辑');
    const patch = record(request.patch, 'patch');
    if (!Object.keys(patch).length || Object.keys(patch).some(key => !['dialogue', 'scene', 'title'].includes(key))) fail('仅允许编辑台词、场景和标题');
    for (const [key, value] of Object.entries(patch)) if (typeof value !== 'string' || value.length > (key === 'dialogue' ? 2000 : 200)) fail('编辑内容格式或长度无效');
    if (typeof patch.dialogue === 'string' && patch.dialogue !== shot.audioText) { this.invalidateShot(shot, 'all'); shot.audioText = patch.dialogue; }
    if (typeof patch.scene === 'string' && patch.scene !== shot.scene) { this.invalidateShot(shot, 'frame'); shot.scene = patch.scene; }
    if (typeof patch.title === 'string') shot.title = patch.title;
    await this.save(ownerId, store); return { shot: this.publicShot(shot) };
  }

  private paidRequestId(request: ReferenceVideoRequest): string { const value = text(request.requestId, 'requestId'); if (request.costConfirmed !== true) fail('收费动作必须确认成本'); return value; }
  private beginPaid(store: OwnerStore, op: string, requestId: string, request: ReferenceVideoRequest): void { if (!this.consentView(store).likeness || !this.consentView(store).voice) fail('请先完成肖像和声音双重同意'); store.paidRequests ||= {}; const { op: _requestOp, ...requestWithoutOp } = request; void _requestOp; const fingerprint = createHash('sha256').update(JSON.stringify({ op, ...requestWithoutOp, requestId: undefined })).digest('hex'); const prior = store.paidRequests[requestId]; if (prior && (prior.op !== op || prior.fingerprint !== fingerprint)) fail('requestId已用于其他请求'); if (prior?.status === 'pending') fail('上次收费请求状态未知，禁止自动重发'); store.paidRequests[requestId] = { op, fingerprint, status: 'pending' }; }
  private finishPaid(store: OwnerStore, op: string, requestId: string): void { store.paidRequests ||= {}; const prior = store.paidRequests[requestId]; if (prior && prior.op === op) prior.status = 'done'; }
  private async shotAudio(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (shot.status === 'queued' || shot.status === 'processing') fail('视频任务处理中，请勿重做音频');
    if (!store.voiceId) fail('请先登记音色');
    const dialogue = typeof request.dialogue === 'string' && request.dialogue.trim() ? request.dialogue.trim() : shot.audioText;
    if (!dialogue?.trim() || dialogue.length > 2000) fail('缺少实际台词或单镜台词超过 2000 字');
    const requestId = this.paidRequestId(request); this.beginPaid(store, 'shot.audio', requestId, request);
    this.invalidateShot(shot, dialogue === shot.audioText ? 'audio' : 'all'); shot.audioText = dialogue;
    await this.save(ownerId, store);
    // 已登记音色通过编号合成，原录样只用于登记，不再参与逐镜生成。
    const audio = await this.cloudAction(ownerId, { op: 'shot.audio', voiceId: store.voiceId, text: dialogue, requestId, costConfirmed: request.costConfirmed }, true);
    shot.audioAssetId = text(audio.assetId, 'assetId');
    const material = await this.materializeCloudAsset(ownerId, store, audio.content || audio.assetId, 'audio/wav');
    shot.audioPath = material.path; shot.audioPreviewUrl = material.previewUrl;
    this.finishPaid(store, 'shot.audio', requestId); await this.save(ownerId, store); return { shot: this.publicShot(shot) };
  }

  private async shotFrame(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (shot.status === 'queued' || shot.status === 'processing') fail('视频任务处理中，请勿重做画面');
    const portraits = store.assets.filter(item => IMAGE_TYPES.has(item.type) && (item.role === 'portrait' || item.isPrimary));
    if (!portraits.length) fail('请先在人像区上传本人图片');
    const others = store.assets.filter(item => IMAGE_TYPES.has(item.type) && item.role === 'background' && (!item.sceneGroup || item.sceneGroup === shot.scene));
    const images = [...portraits, ...others];
    const capabilities = await this.cloudAction(ownerId, { op: 'capabilities' }, false);
    const advertisedLimit = capabilities.frameMaxImages;
    const maxImages = typeof advertisedLimit === 'number' && Number.isInteger(advertisedLimit) && advertisedLimit > 0 && advertisedLimit <= 10 ? advertisedLimit : 10;
    if (images.length > maxImages) fail('本镜参考图超过当前模型的 ' + maxImages + ' 张上限，请明确选择后重试');
    const imageDataUrls = await Promise.all(images.map(async image => dataUrl(image.type, await fs.readFile(path.join(this.ownerDirectory(ownerId), image.relativePath)))));
    const dialogue = typeof request.dialogue === 'string' && request.dialogue.trim() ? request.dialogue.trim() : shot.audioText;
    const prompt = text(request.prompt || ['前 ' + portraits.length + ' 张为同一人物的人像参考，保持人物身份；其余参考图用于背景、物品与场景。', shot.scene, dialogue].filter(Boolean).join('；'), 'prompt');
    const requestId = this.paidRequestId(request); this.beginPaid(store, 'shot.frame', requestId, request); this.invalidateShot(shot, 'frame'); await this.save(ownerId, store);
    const remote = await this.cloudAction(ownerId, { op: 'shot.frame', imageDataUrls, prompt, requestId, costConfirmed: request.costConfirmed }, true);
    shot.frameAssetId = text(remote.assetId, 'assetId'); const material = await this.materializeCloudAsset(ownerId, store, remote.content || shot.frameAssetId, 'image/png');
    shot.framePath = material.path; shot.framePreviewUrl = material.previewUrl; this.finishPaid(store, 'shot.frame', requestId); await this.save(ownerId, store); return { shot: this.publicShot(shot) };
  }

  private findShot(project: StoredProject, request: ReferenceVideoRequest): StoredShot { const shot = project.shots.find(item => item.id === text(request.shotId, 'shotId')); if (!shot) fail('分镜不存在'); return shot; }
  private publicShot(shot: StoredShot): ReferenceVideoShot {
    return { id: shot.id, shotNumber: shot.shotNumber, title: shot.title, scene: shot.scene, scriptId: shot.scriptId, snapshotId: shot.snapshotId, storyboardId: shot.storyboardId, dialogue: shot.audioText || '', audioConfirmed: shot.audioConfirmed === true, frameConfirmed: shot.frameConfirmed === true, audioPrepared: Boolean(shot.audioPath && shot.audioAssetId && shot.audioPreviewUrl), framePrepared: Boolean(shot.framePath && shot.frameAssetId && shot.framePreviewUrl), status: shot.status, audioPreviewUrl: shot.audioPreviewUrl, framePreviewUrl: shot.framePreviewUrl, videoPreviewUrl: shot.videoPreviewUrl };
  }

  private async confirmShot(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request); if (request.audioConfirmed === true && !shot.audioPreviewUrl || request.frameConfirmed === true && !shot.framePreviewUrl) fail('确认前必须先取得对应试镜预览'); if (request.audioConfirmed === true) shot.audioConfirmed = true; if (request.frameConfirmed === true) shot.frameConfirmed = true; await this.save(ownerId, store); return { shot: this.publicShot(shot) }; }
  private async shotSubmit(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (shot.status === 'queued' || shot.status === 'processing') fail('本镜已在生成中，请刷新状态，不要重复提交');
    if (!shot.audioConfirmed || !shot.frameConfirmed || !shot.audioAssetId || !shot.frameAssetId) fail('必须先分别确认音频和画面');
    const references = store.assets.filter(item => item.role === 'referenceVideo' && item.status !== 'failed');
    validateReferenceVideoBatch(references);
    if (references.length) {
      const capabilities = await this.cloudAction(ownerId,{op:'capabilities'},false);
      if (capabilities.referenceVideoSupported !== true) throw Object.assign(new Error('当前视频协议未适配参考视频；请移除参考视频或明确选择已适配协议，不会自动忽略素材或更换供应商。'),{code:'REFERENCE_VIDEO_UNSUPPORTED'});
    }
    const referenceVideoDataUrls: string[] = [];
    for (const asset of references) {
      const file = path.resolve(this.ownerDirectory(ownerId),asset.relativePath);
      if (!isInside(this.ownerDirectory(ownerId),file) || (await fs.lstat(file)).isSymbolicLink()) fail('参考视频位置无效');
      const bytes = await fs.readFile(file);
      if (createHash('sha256').update(bytes).digest('hex') !== asset.bytesSha256) throw Object.assign(new Error('参考视频已变更，请重新导入。'),{code:'REFERENCE_VIDEO_CHANGED'});
      referenceVideoDataUrls.push(dataUrl('video/mp4',bytes));
    }
    const requestId = this.paidRequestId(request); this.beginPaid(store, 'shot.submit', requestId, request); await this.save(ownerId, store);
    const remote = await this.cloudAction(ownerId, { op: 'shot.submit', frameAssetId: shot.frameAssetId, audioAssetId: shot.audioAssetId, requestId, costConfirmed: request.costConfirmed, riskConfirmed: request.riskConfirmed === true, ...(referenceVideoDataUrls.length ? {referenceVideoDataUrls,prompt:'以图1作为人物与场景依据，参考'+references.map((_,i) => '视频'+(i+1)).join('、')+'中的动作与运镜。人物口播台词：'+(shot.audioText || shot.dialogue || '')} : {}) }, true);
    this.finishPaid(store, 'shot.submit', requestId); shot.cloudShotId = text(remote.shotId, 'shotId'); shot.status = 'queued'; shot.videoPath = undefined; shot.videoPreviewUrl = undefined;
    await this.save(ownerId, store); return { shot: this.publicShot(shot), job: { status: 'queued', shotId: shot.cloudShotId } };
  }

  private async shotPoll(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (!shot.cloudShotId) fail('本镜尚未提交');
    if ((shot.status === 'ready' || shot.status === 'adopted') && shot.videoPath) return { shot: this.publicShot(shot), job: { status: 'succeeded' } };
    const remote = await this.cloudAction(ownerId, { op: 'shot.poll', shotId: shot.cloudShotId, requestId: typeof request.requestId === 'string' && request.requestId ? request.requestId : this.id() }, false);
    if (remote.status === 'succeeded' && remote.assetId) { const material = await this.materializeCloudAsset(ownerId, store, remote.assetId, 'video/mp4'); shot.videoAssetId = material.id; shot.videoPath = material.path; shot.videoPreviewUrl = material.previewUrl; shot.status = 'ready'; }
    else if (remote.status === 'failed') shot.status = 'failed'; else shot.status = 'processing';
    await this.save(ownerId, store); return { shot: this.publicShot(shot), job: remote };
  }

  private async shotAdopt(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const { store, project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request); if (shot.status !== 'ready') fail('只有就绪分镜才能采用'); shot.status = 'adopted'; await this.save(ownerId, store); return { shot: this.publicShot(shot) }; }
  private async completeArtifact(ownerId:string,file:string,label:string,maxBytes?:number):Promise<string>{
    if(!path.isAbsolute(file)||!isInside(this.ownerDirectory(ownerId),file))fail(label+'位置无效');
    const info=await fs.lstat(file).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')fail(label+'本机文件已丢失；请恢复本机文件或使用此前保存的成片，不会自动重新付费生成。');throw error;});
    if(!info.isFile()||info.isSymbolicLink()||!info.size||!isInside(await fs.realpath(this.ownerDirectory(ownerId)),await fs.realpath(file)))fail(label+'本机文件无效');
    if(maxBytes&&info.size>maxBytes)fail('成片超过 200 MB，请保存后使用本地播放器查看');
    return file;
  }
  private async exportProject(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { project } = await this.project(ownerId, request.projectId);
    if(request.generated===true||project.complete?.plan.mode==='single-pass')return this.saveGeneratedVideos(ownerId,project,request);
    if(project.complete){
      const task=project.complete;if(task.status!=='succeeded'||!task.outputPath)fail('整片尚未完成，不能保存旧结果');
      await this.completeArtifact(ownerId,task.outputPath,'成片');
      const subtitleFile=request.includeSubtitles===true&&task.subtitlePath?await this.completeArtifact(ownerId,task.subtitlePath,'字幕'):undefined;
      if(request.format!=='mp4')fail('只支持MP4导出');
      const selected=this.deps.chooseExport?await this.deps.chooseExport(ownerId,this.projectView(project)!):path.join(this.ownerDirectory(ownerId),'exports',project.id+'.mp4');
      if(!selected)return {canceled:true};this.validateOutput(selected);await fs.mkdir(path.dirname(selected),{recursive:true});
      if(path.resolve(selected)!==path.resolve(task.outputPath))await fs.copyFile(task.outputPath,selected);
      let subtitles:string|undefined;if(subtitleFile){subtitles=selected.slice(0,-4)+'.srt';if(path.resolve(subtitles)!==path.resolve(subtitleFile))await fs.copyFile(subtitleFile,subtitles);}
      return {download:selected,...(subtitles?{subtitles}:{})};
    }
    this.requireAdopted(project);
    if (request.format !== 'mp4') fail('只支持 MP4 导出');
    const selected = this.deps.chooseExport ? await this.deps.chooseExport(ownerId, this.projectView(project)!) : undefined;
    if (this.deps.chooseExport && !selected) return { canceled: true };
    const outputPath = selected || path.join(this.ownerDirectory(ownerId), 'exports', project.id + '.mp4'); this.validateOutput(outputPath);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const result = await this.deps.exportVideo(this.exportShots(project.shots), outputPath);
    const download = typeof result === 'string' ? result : result.outputPath || result.path;
    if (!download) fail('导出服务未返回文件'); return { download };
  }

  private async saveGeneratedVideos(ownerId:string,project:StoredProject,request:ReferenceVideoRequest):Promise<JsonRecord>{
    if(request.format!=='mp4')fail('只支持MP4保存');
    const files=project.complete?.plan.mode==='single-pass'?[project.complete.rawVideoPath||project.complete.outputPath].filter((f):f is string=>Boolean(f)):
      (project.complete?project.complete.segments:project.shots).map(s=>s.videoPath).filter((f):f is string=>Boolean(f));
    if(!files.length)fail('尚无已下载的视频可保存；不会为保存而重新生成');
    for(const file of files)await this.completeArtifact(ownerId,file,'已生成视频');
    const {store}=await this.project(ownerId,project.id);
    const protectedFiles=[...store.assets.map(a=>path.resolve(this.ownerDirectory(ownerId),a.relativePath)),...files,...store.projects.flatMap(p=>[p.complete?.outputPath,p.complete?.subtitlePath,p.complete?.rawVideoPath,...(p.complete?.segments||[]).flatMap(s=>[s.videoPath,s.audioPath]),...p.shots.flatMap(s=>[s.videoPath,s.audioPath,s.framePath])])].filter((f):f is string=>Boolean(f));
    const copy=async(source:string,target:string,exclusive=false)=>{
      this.validateOutput(target);await fs.mkdir(path.dirname(target),{recursive:true});
      const destination=path.join(await fs.realpath(path.dirname(target)),path.basename(target));
      for(const input of protectedFiles){const real=await fs.realpath(input).catch(()=>path.resolve(input));if(real.toLowerCase()===destination.toLowerCase())fail('保存位置不能覆盖原始视频或输入素材');}
      const existing=await fs.lstat(target).catch(error=>{if(error.code!=='ENOENT')throw error;return undefined;});
      if(existing && (!existing.isFile()||existing.isSymbolicLink()))fail('保存目标不是普通文件');
      await fs.copyFile(source,target,exclusive?1:0);
    };
    if(files.length===1){
      const selected=this.deps.chooseExport?await this.deps.chooseExport(ownerId,this.projectView(project)!):path.join(this.ownerDirectory(ownerId),'exports',project.id+'-generated.mp4');
      if(!selected)return {canceled:true};await copy(files[0],selected);return {download:selected,downloads:[selected]};
    }
    const directory=this.deps.chooseExportDirectory?await this.deps.chooseExportDirectory(ownerId,this.projectView(project)!):undefined;
    if(!directory)return {canceled:true};if(!path.isAbsolute(directory))fail('请选择绝对目录');
    const downloads:string[]=[];
    // 历史片段分别复制，绝不调用合成服务，也不覆盖上次导出。
    for(let i=0;i<files.length;i++){const target=path.join(directory,project.id+'-generated-'+(i+1)+'-'+this.id()+'.mp4');await copy(files[i],target,true);downloads.push(target);}
    return {downloads,download:directory};
  }

  private requireAdopted(project: StoredProject): void {
    if (!project.shots.length || project.shots.some(shot => shot.status !== 'adopted' || !shot.videoPath || !shot.audioPath)) fail('请先预览并采用所有已生成镜头，再预览或保存成片');
  }

  private validateOutput(outputPath: string): void {
    if (!path.isAbsolute(outputPath) || path.extname(outputPath).toLowerCase() !== '.mp4') fail('导出位置必须是绝对 MP4 路径');
  }

  private exportShots(shots: StoredShot[]): Array<{ type: 'talk'; videoPath: string; audioPath: string }> {
    return shots.map(shot => ({ type: 'talk', videoPath: shot.videoPath || fail('分镜没有生成视频'), audioPath: shot.audioPath || fail('分镜缺少已确认音频') }));
  }

  private async previewProject(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { project } = await this.project(ownerId, request.projectId);
    if(request.generated===true || project.complete?.plan.mode==='single-pass'){
      const file=project.complete?.plan.mode==='single-pass'?(project.complete.outputPath||project.complete.rawVideoPath):
        (project.complete?project.complete.segments:project.shots).find(s=>s.videoPath)?.videoPath;
      if(!file)fail('尚无本机视频可预览');await this.completeArtifact(ownerId,file,'已生成视频',200*1024*1024);
      return {previewUrl:dataUrl('video/mp4',await fs.readFile(file))};
    }
    if(project.complete){if(project.complete.status!=='succeeded'||!project.complete.outputPath)fail('整片尚未生成完成，不能预览旧结果');const file=await this.completeArtifact(ownerId,project.complete.outputPath,'成片',200*1024*1024);return {previewUrl:dataUrl('video/mp4',await fs.readFile(file))};}
    this.requireAdopted(project);
    const fingerprint = createHash('sha256').update(JSON.stringify(project.shots.map(shot => [shot.videoAssetId, shot.audioAssetId]))).digest('hex').slice(0, 16);
    const directory = path.join(this.ownerDirectory(ownerId), 'previews'); await fs.mkdir(directory, { recursive: true });
    const outputPath = path.join(directory, project.id + '-' + fingerprint + '.mp4');
    try { await fs.access(outputPath); } catch { await this.deps.exportVideo(this.exportShots(project.shots), outputPath); }
    const info = await fs.stat(outputPath); if (info.size > 200 * 1024 * 1024) fail('成片超过 200 MB，请保存到本地播放器查看');
    return { previewUrl: dataUrl('video/mp4', await fs.readFile(outputPath)) };
  }

  private async downloadShot(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> {
    const { project } = await this.project(ownerId, request.projectId); const shot = this.findShot(project, request);
    if (!['ready', 'adopted'].includes(shot.status || '') || !shot.videoPath) fail('本镜尚未生成成功，不能下载');
    const selected = this.deps.chooseExport ? await this.deps.chooseExport(ownerId, { ...this.projectView(project)!, shots: [this.publicShot(shot)] }) : undefined;
    if (this.deps.chooseExport && !selected) return { canceled: true };
    const outputPath = selected || path.join(this.ownerDirectory(ownerId), 'exports', shot.id + '.mp4'); this.validateOutput(outputPath);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    // 与成片保持同一处理链：使用已确认口播音轨并保留 AI 标识，不调用生成模型。
    const result = await this.deps.exportVideo(this.exportShots([shot]), outputPath);
    const download = typeof result === 'string' ? result : result.outputPath || result.path; if (!download) fail('导出服务未返回文件');
    return { download };
  }

  private async materializeCloudAsset(ownerId: string, store: OwnerStore, input: unknown, mime: string): Promise<StoredAsset & { path: string; previewUrl: string }> { const value = text(input, 'asset'); let bytes: Buffer; let detected = mime; if (value.startsWith('data:')) { detected = value.slice(5, value.indexOf(';')) || mime; bytes = decodeBase64(value); } else if (/^https:\/\//i.test(value)) { const response = await fetch(value, { redirect: 'error' }); if (!response.ok) fail('云端媒体下载失败'); detected = response.headers.get('content-type')?.split(';')[0] || mime; bytes = Buffer.from(await response.arrayBuffer()); } else { const remote = await this.cloudAction(ownerId, { op: 'asset.get', assetId: value }, false); return this.materializeCloudAsset(ownerId, store, remote.content, mime); } const asset = await this.persistBytes(ownerId, store, `${this.id()}${extension(detected)}`, detected, bytes); asset.previewUrl = dataUrl(detected, bytes); await this.save(ownerId, store); return { ...asset, path: path.join(this.ownerDirectory(ownerId), asset.relativePath), previewUrl: asset.previewUrl }; }

  private async assetPreview(ownerId: string, request: ReferenceVideoRequest): Promise<JsonRecord> { const store = await this.load(ownerId); const asset = store.assets.find(item => item.id === text(request.assetId, 'assetId')); if (!asset) fail('素材不存在'); return { asset: await this.assetViewWithContent(ownerId, store, asset) }; }
  private async cloudAction(ownerId: string, request: JsonRecord, charged: boolean): Promise<JsonRecord> { try { if (!this.deps.cloud) fail('数字人模型尚未就绪'); if (charged && request.costConfirmed !== true) fail('收费动作必须确认成本'); await this.deps.assertCurrent?.(); const payload = { ...request, ...(request.requestId ? { requestId: request.requestId } : {}) }; const response = await this.deps.cloud(ownerId, payload); const body = record(response, '模型运行器响应'); if (body.success === false) { const error = record(body.error, '模型运行器错误'); const details=safeProviderFailure(error.providerFailure); throw Object.assign(new Error(details?providerFailureMessage(details):typeof error.message === 'string'?error.message:'模型操作失败'),{code:typeof error.code==='string'?error.code:'PROVIDER_ERROR',providerFailure:details}); } return record(body.data || body, '模型运行器数据'); } catch (error) { this.diagnostics.failure('reference.bridge.model-failed', referenceDiagnosticAction(request.op), error); throw error; } }
}
export function createReferenceDesktopBridge(deps: ReferenceDesktopBridgeDeps): ReferenceDesktopBridge { return new ReferenceDesktopBridge(deps); }
