import { createHash, randomUUID } from 'node:crypto';

export type ReferenceDesktopStatus = 'draft' | 'ready' | 'auditioning' | 'auditioned' | 'queued' | 'running' | 'succeeded' | 'failed' | 'withdrawn';
export type ReferenceDesktopAssetKind = 'portrait' | 'referenceImage' | 'referenceVideo' | 'recording';

export interface ReferenceDesktopAsset {
  id: string;
  ownerId: string;
  projectId: string;
  kind: ReferenceDesktopAssetKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  path: string;
  createdAt: string;
}

export interface ReferenceDesktopProject {
  id: string;
  ownerId: string;
  purpose: string;
  status: ReferenceDesktopStatus;
  createdAt: string;
  updatedAt: string;
  assets: ReferenceDesktopAsset[];
  selectedHistory?: { id: string; version: string };
  selectedStoryboard?: { id: string; version: string; shotIds: string[] };
  confirmations: { audio: boolean; visual: boolean };
  consent: { portrait: boolean; voice: boolean; purpose: boolean; version: string };
  task?: ReferenceDesktopTask;
  output?: { assetId: string; path: string; createdAt: string };
  withdrawnAt?: string;
}

export interface ReferenceDesktopTask {
  id: string;
  operation: 'generate';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  attempt: number;
  inputHash: string;
  outputAssetId?: string;
  outputPath?: string;
  error?: string;
  updatedAt: string;
}

export interface ReferenceDesktopHistorySnapshot { id: string; version: string; ownerId: string; purpose?: string; }
export interface ReferenceDesktopStoryboard { id: string; version: string; ownerId: string; shotIds: string[]; }
export interface ReferenceDesktopStoredAssetInput { kind: ReferenceDesktopAssetKind; fileName: string; mimeType: string; sizeBytes: number; sourcePath: string; }

export interface ReferenceDesktopPersistence {
  listProjects(ownerId: string): Promise<ReferenceDesktopProject[]>;
  getProject(ownerId: string, projectId: string): Promise<ReferenceDesktopProject | undefined>;
  saveProject(ownerId: string, project: ReferenceDesktopProject): Promise<void>;
}

export interface ReferenceDesktopMedia {
  storeAsset(input: { ownerId: string; projectId: string; asset: ReferenceDesktopStoredAssetInput; assetId: string }): Promise<{ path: string }>;
  deleteAsset?(input: { ownerId: string; projectId: string; asset: ReferenceDesktopAsset }): Promise<void>;
}

export interface ReferenceDesktopHistory {
  getSnapshot(ownerId: string, id: string): Promise<ReferenceDesktopHistorySnapshot | undefined>;
  getStoryboard(ownerId: string, id: string): Promise<ReferenceDesktopStoryboard | undefined>;
  isCurrent?(ownerId: string, kind: 'history' | 'storyboard', id: string, version: string): Promise<boolean>;
}

export interface ReferenceDesktopTaskRunner {
  generate(input: { ownerId: string; project: ReferenceDesktopProject; task: ReferenceDesktopTask }): Promise<{ assetId: string; path: string }>;
}

export interface ReferenceDesktopExporter {
  export(input: { ownerId: string; project: ReferenceDesktopProject; output: { assetId: string; path: string } }): Promise<{ path: string }>;
  withdraw?(input: { ownerId: string; project: ReferenceDesktopProject; output: { assetId: string; path: string } }): Promise<void>;
}

export interface ReferenceDesktopDeps {
  persistence: ReferenceDesktopPersistence;
  media: ReferenceDesktopMedia;
  history: ReferenceDesktopHistory;
  taskRunner: ReferenceDesktopTaskRunner;
  exporter: ReferenceDesktopExporter;
  now?: () => string;
  id?: () => string;
  audition?: (input: { ownerId: string; project: ReferenceDesktopProject }) => Promise<{ assetId: string; path: string }>;
}

export type ReferenceDesktopRequest =
  | { action: 'create'; purpose: string; consent: ReferenceDesktopProject['consent'] }
  | { action: 'get'; projectId: string }
  | { action: 'list' }
  | { action: 'addAsset'; projectId: string; asset: ReferenceDesktopStoredAssetInput }
  | { action: 'selectHistory'; projectId: string; historyId: string }
  | { action: 'selectStoryboard'; projectId: string; storyboardId: string; shotIds?: string[] }
  | { action: 'confirm'; projectId: string; audio: boolean; visual: boolean }
  | { action: 'audition'; projectId: string }
  | { action: 'adopt'; projectId: string }
  | { action: 'submit'; projectId: string }
  | { action: 'recover'; projectId: string }
  | { action: 'export'; projectId: string }
  | { action: 'withdraw'; projectId: string };

export class ReferenceDesktopError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'ReferenceDesktopError'; }
}

const LIMITS = { portrait: 20 * 1024 * 1024, referenceImage: 20 * 1024 * 1024, referenceVideo: 200 * 1024 * 1024, recording: 50 * 1024 * 1024 } as const;
const MIME_TYPES: Record<ReferenceDesktopAssetKind, readonly string[]> = {
  portrait: ['image/jpeg', 'image/png', 'image/webp'],
  referenceImage: ['image/jpeg', 'image/png', 'image/webp'],
  referenceVideo: ['video/mp4', 'video/webm', 'video/quicktime'],
  recording: ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp4', 'audio/webm'],
};

function fail(code: string, message: string): never { throw new ReferenceDesktopError(code, message); }
function nonEmpty(value: string, field: string): string { if (typeof value !== 'string' || !value.trim()) fail('INVALID_INPUT', `${field}不能为空`); return value.trim(); }
function owner(value: string): string { return nonEmpty(value, 'ownerId'); }
function hashProject(project: ReferenceDesktopProject): string {
  return createHash('sha256').update(JSON.stringify({ purpose: project.purpose, assets: project.assets.map(a => [a.id, a.kind, a.sizeBytes]), history: project.selectedHistory, storyboard: project.selectedStoryboard, confirmations: project.confirmations, consent: project.consent })).digest('hex');
}

export class ReferenceDesktopService {
  private readonly now: () => string;
  private readonly id: () => string;
  constructor(private readonly deps: ReferenceDesktopDeps) { this.now = deps.now ?? (() => new Date().toISOString()); this.id = deps.id ?? randomUUID; }

  async run(ownerId: string, req: ReferenceDesktopRequest, _context?: unknown): Promise<unknown> {
    ownerId = owner(ownerId);
    switch (req.action) {
      case 'create': return this.create(ownerId, req.purpose, req.consent);
      case 'list': return this.deps.persistence.listProjects(ownerId);
      case 'get': return this.get(ownerId, req.projectId);
      case 'addAsset': return this.addAsset(ownerId, req.projectId, req.asset);
      case 'selectHistory': return this.selectHistory(ownerId, req.projectId, req.historyId);
      case 'selectStoryboard': return this.selectStoryboard(ownerId, req.projectId, req.storyboardId, req.shotIds);
      case 'confirm': return this.confirm(ownerId, req.projectId, req.audio, req.visual);
      case 'audition': return this.audition(ownerId, req.projectId);
      case 'adopt': return this.adopt(ownerId, req.projectId);
      case 'submit': return this.submit(ownerId, req.projectId);
      case 'recover': return this.recover(ownerId, req.projectId);
      case 'export': return this.export(ownerId, req.projectId);
      case 'withdraw': return this.withdraw(ownerId, req.projectId);
    }
  }

  private async get(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> {
    const project = await this.deps.persistence.getProject(ownerId, nonEmpty(projectId, 'projectId'));
    if (!project || project.ownerId !== ownerId) fail('NOT_FOUND', '项目不存在');
    return project;
  }
  private async save(project: ReferenceDesktopProject): Promise<ReferenceDesktopProject> { project.updatedAt = this.now(); await this.deps.persistence.saveProject(project.ownerId, project); return project; }
  private async create(ownerId: string, purpose: string, consent: ReferenceDesktopProject['consent']): Promise<ReferenceDesktopProject> {
    nonEmpty(purpose, 'purpose');
    if (!consent?.portrait || !consent.voice || !consent.purpose || !nonEmpty(consent.version, 'consent.version')) fail('CONSENT_REQUIRED', '必须完整确认肖像、声音、用途和告知版本');
    const timestamp = this.now();
    return this.save({ id: this.id(), ownerId, purpose: purpose.trim(), status: 'draft', createdAt: timestamp, updatedAt: timestamp, assets: [], confirmations: { audio: false, visual: false }, consent: { ...consent } });
  }
  private async addAsset(ownerId: string, projectId: string, input: ReferenceDesktopStoredAssetInput): Promise<ReferenceDesktopProject> {
    const project = await this.get(ownerId, projectId);
    if (project.status === 'withdrawn' || project.status === 'succeeded') fail('PROJECT_CLOSED', '项目已结束，不能继续添加素材');
    if (!input || !['portrait', 'referenceImage', 'referenceVideo', 'recording'].includes(input.kind)) fail('INVALID_ASSET_KIND', '素材类型不受支持');
    nonEmpty(input.fileName, 'asset.fileName'); nonEmpty(input.sourcePath, 'asset.sourcePath');
    if (!MIME_TYPES[input.kind].includes(input.mimeType)) fail('UNSUPPORTED_FORMAT', '素材格式不受支持');
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > LIMITS[input.kind]) fail('ASSET_TOO_LARGE', '素材大小超出限制');
    const result = await this.deps.media.storeAsset({ ownerId, projectId, asset: input, assetId: this.id() });
    project.assets.push({ id: this.id(), ownerId, projectId, kind: input.kind, fileName: input.fileName, mimeType: input.mimeType, sizeBytes: input.sizeBytes, path: result.path, createdAt: this.now() });
    return this.save(project);
  }
  private async selectHistory(ownerId: string, projectId: string, historyId: string): Promise<ReferenceDesktopProject> {
    const project = await this.get(ownerId, projectId); const snapshot = await this.deps.history.getSnapshot(ownerId, nonEmpty(historyId, 'historyId'));
    if (!snapshot || snapshot.ownerId !== ownerId) fail('HISTORY_NOT_FOUND', '历史快照不存在或无权访问');
    project.selectedHistory = { id: snapshot.id, version: snapshot.version }; return this.save(project);
  }
  private async selectStoryboard(ownerId: string, projectId: string, storyboardId: string, shotIds?: string[]): Promise<ReferenceDesktopProject> {
    const project = await this.get(ownerId, projectId); const storyboard = await this.deps.history.getStoryboard(ownerId, nonEmpty(storyboardId, 'storyboardId'));
    if (!storyboard || storyboard.ownerId !== ownerId) fail('STORYBOARD_NOT_FOUND', '分镜不存在或无权访问');
    const selected = shotIds ? [...new Set(shotIds)].filter(id => storyboard.shotIds.includes(id)) : storyboard.shotIds;
    if (!selected.length) fail('INVALID_STORYBOARD', '至少选择一个有效分镜');
    project.selectedStoryboard = { id: storyboard.id, version: storyboard.version, shotIds: selected }; return this.save(project);
  }
  private async confirm(ownerId: string, projectId: string, audio: boolean, visual: boolean): Promise<ReferenceDesktopProject> {
    const project = await this.get(ownerId, projectId);
    if (!project.selectedHistory || !project.selectedStoryboard) fail('SELECTION_REQUIRED', '必须先选择历史快照和分镜');
    await this.assertCurrent(ownerId, project);
    project.confirmations = { audio: Boolean(audio), visual: Boolean(visual) };
    if (!audio || !visual) fail('CONFIRMATION_REQUIRED', '必须确认音频和画面');
    project.status = 'ready'; return this.save(project);
  }
  private async assertCurrent(ownerId: string, project: ReferenceDesktopProject): Promise<void> {
    if (this.deps.history.isCurrent && project.selectedHistory && !await this.deps.history.isCurrent(ownerId, 'history', project.selectedHistory.id, project.selectedHistory.version)) fail('VERSION_STALE', '历史版本已失效，请重新选择');
    if (this.deps.history.isCurrent && project.selectedStoryboard && !await this.deps.history.isCurrent(ownerId, 'storyboard', project.selectedStoryboard.id, project.selectedStoryboard.version)) fail('VERSION_STALE', '分镜版本已失效，请重新选择');
  }
  private async audition(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> {
    if (!this.deps.audition) fail('AUDITION_UNAVAILABLE', '当前未配置试镜能力');
    const project = await this.get(ownerId, projectId); if (project.status !== 'ready') fail('NOT_READY', '确认音频和画面后才能试镜');
    project.status = 'auditioning'; await this.save(project);
    try { const output = await this.deps.audition({ ownerId, project }); if (!output?.assetId || !output.path) fail('AUDITION_INVALID', '试镜未返回有效媒体'); project.status = 'auditioned'; return this.save(project); }
    catch (error) { project.status = 'failed'; project.task = { id: this.id(), operation: 'generate', status: 'failed', attempt: 0, inputHash: hashProject(project), error: error instanceof Error ? error.message : String(error), updatedAt: this.now() }; await this.save(project); throw error; }
  }
  private async adopt(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> { const project = await this.get(ownerId, projectId); if (project.status !== 'auditioned') fail('AUDITION_REQUIRED', '必须先完成试镜才能采用'); project.status = 'ready'; return this.save(project); }
  private async submit(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> {
    const project = await this.get(ownerId, projectId); if (!['ready', 'auditioned', 'failed'].includes(project.status)) fail('NOT_READY', '项目当前不可提交'); await this.assertCurrent(ownerId, project);
    if (!project.confirmations.audio || !project.confirmations.visual) fail('CONFIRMATION_REQUIRED', '必须确认音频和画面');
    if (project.task?.status === 'queued' || project.task?.status === 'running') return project;
    project.task = { id: project.task?.id ?? this.id(), operation: 'generate', status: 'queued', attempt: project.task?.attempt ?? 0, inputHash: hashProject(project), updatedAt: this.now() }; project.status = 'queued'; await this.save(project);
    return this.runTask(ownerId, project);
  }
  private async recover(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> { const project = await this.get(ownerId, projectId); if (project.status !== 'failed' || !project.task) fail('NOT_RECOVERABLE', '没有可恢复的失败任务'); return this.runTask(ownerId, project); }
  private async runTask(ownerId: string, project: ReferenceDesktopProject): Promise<ReferenceDesktopProject> {
    const task = project.task!; task.status = 'running'; task.attempt += 1; task.updatedAt = this.now(); project.status = 'running'; await this.save(project);
    try { const output = await this.deps.taskRunner.generate({ ownerId, project, task }); if (!output?.assetId || !output.path) fail('TASK_INVALID_OUTPUT', '生成任务未返回有效输出'); task.status = 'succeeded'; task.outputAssetId = output.assetId; task.outputPath = output.path; task.updatedAt = this.now(); project.output = { assetId: output.assetId, path: output.path, createdAt: this.now() }; project.status = 'succeeded'; return this.save(project); }
    catch (error) { task.status = 'failed'; task.error = error instanceof Error ? error.message : String(error); task.updatedAt = this.now(); project.status = 'failed'; await this.save(project); throw error; }
  }
  private async export(ownerId: string, projectId: string): Promise<{ project: ReferenceDesktopProject; path: string }> { const project = await this.get(ownerId, projectId); if (project.status !== 'succeeded' || !project.output) fail('OUTPUT_REQUIRED', '生成成功后才能导出'); const result = await this.deps.exporter.export({ ownerId, project, output: project.output }); if (!result?.path) fail('EXPORT_INVALID_OUTPUT', '导出未返回有效文件'); return { project, path: result.path }; }
  private async withdraw(ownerId: string, projectId: string): Promise<ReferenceDesktopProject> { const project = await this.get(ownerId, projectId); if (!project.output) fail('OUTPUT_REQUIRED', '没有可撤回的输出'); if (this.deps.exporter.withdraw) await this.deps.exporter.withdraw({ ownerId, project, output: project.output }); project.status = 'withdrawn'; project.withdrawnAt = this.now(); return this.save(project); }
}

export function createReferenceDesktop(deps: ReferenceDesktopDeps): ReferenceDesktopService { return new ReferenceDesktopService(deps); }
