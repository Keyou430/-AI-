import { TRENDING_PLATFORMS, type TrendingPlatform, type IndustryProfile, type HotspotItem } from './services/trendingTypes';
import { ImageTextAssets } from './services/imageTextAssets';
import { recoverImageTextCleanup } from './services/imageTextDeletion';
import { ImageAssetLocationService } from './services/imageAssetLocation';
import { registerImageTextHandlers } from './services/imageTextIpc';
import { StorageLocationService } from './services/storageLocation';
import { userFacingError } from './services/userFacingError';
import { LocalProviderService } from './services/localProviderService';
import { ProviderResetService } from './services/providerResetService';
import type { ProviderModuleInput } from './services/providerTypes';
import { testProviderConnection } from './services/providerConnectionTest';
import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu } from 'electron';
import { AuthError } from './services/authError';
import { createDesktopAuth } from './services/desktopAuth';
import { ensureMacAuthBinding } from './services/macAuthSetup';
import { RemoteAuthService } from './services/remoteAuthService';
import type { IpcMainInvokeEvent } from 'electron';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { RuntimeLogger, installProcessErrorLogging } from './services/runtimeLogger';
import fs from 'fs/promises';
import { parseShortVideoLink, VideoParseRequest } from './services/videoParser';
import {
  streamGenerateScript,
  testLLMConnection,
  LLMGenerateRequest,
  LLMConnectionConfig,
} from './services/llmService';
import {
  LocalSQLiteManager,
  DBHistoryRecord,
  HistoryQueryFilter,
} from './db/sqliteService';
import {
  parseLocalKnowledgeFile,
  parseKnowledgeBuffer,
} from './services/knowledgeParser';
import {
  getAllPlatformHotspots,
  getPlatformHotspots,
} from './services/trendingProvider';
import {
  analyzeProfileWithLLM,
  rankHotspotsWithLLM,
} from './services/trendingIpc';

let mainWindow: BrowserWindow | null = null;

const runtimeLogger = new RuntimeLogger(path.join(app.getPath('userData'), 'logs'));
installProcessErrorLogging(runtimeLogger, (code) => app.exit(code));
runtimeLogger.write('info', 'app.start', {
  appVersion: app.getVersion(), electronVersion: process.versions.electron,
  nodeVersion: process.versions.node, platform: process.platform, arch: process.arch,
});
app.on('child-process-gone', (_event, details) => {
  runtimeLogger.write('error', 'process.child-gone', {
    processType: details.type, reason: details.reason, exitCode: details.exitCode,
  });
});

let storageLocation: StorageLocationService;
let imageAssetLocation: ImageAssetLocationService;
let sqliteService: LocalSQLiteManager;
let authService: ReturnType<typeof createDesktopAuth>;
const localProviders = new LocalProviderService(app.getPath('userData'), safeStorage);
const providerReset = new ProviderResetService(app.getPath('userData'), () => localProviders.reset());

const activeTasks = new Map<number, Set<AbortController>>();
function cancelTasks(senderId: number) {
  for (const controller of activeTasks.get(senderId) || []) controller.abort();
}
async function withTask<T>(senderId: number, task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  let tasks = activeTasks.get(senderId);
  if (!tasks) { tasks = new Set(); activeTasks.set(senderId, tasks); }
  tasks.add(controller);
  try { return authService instanceof RemoteAuthService ?
    await authService.runAuthorizedTask(senderId, task, AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])) :
    await task(AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])); }
  finally { tasks.delete(controller); if (!tasks.size) activeTasks.delete(senderId); }
}

/** 模型接口配置只读取本机加密保存的那份（保存时已校验 HTTPS），不接受界面传入。 */
function storedLlmConfig(): LLMConnectionConfig {
  const stored = localProviders.read();
  if (!stored.llmApiKey || !stored.llmBaseUrl || !stored.llmModel) {
    throw new Error('请先在“系统设置 → API 接口配置”保存本设备的模型接口地址、模型名称和接口密钥。');
  }
  return { apiKey: stored.llmApiKey, baseURL: stored.llmBaseUrl, model: stored.llmModel };
}

function handle(channel: string, listener: (event: IpcMainInvokeEvent, payload: any, operationId: string) => any,
  options: { public?: boolean; admin?: boolean } = {}) {
  ipcMain.handle(channel, async (event, payload) => {
    const operationId = randomUUID();
    const started = performance.now();
    const context = { operationId, channel, senderId: event.sender.id };
    runtimeLogger.write('info', 'operation.started', context);
    try {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
        throw new AuthError('FORBIDDEN', '请求来源无效');
      }
      // 图文任务在 withTask 内等待实时授权，先登记任务以支持等待期间取消。
      const deferredAuth = authService instanceof RemoteAuthService &&
        ['image-text:plan', 'image-text:generate', 'image-text:cancel'].includes(channel);
      if (deferredAuth && authService instanceof RemoteAuthService && !authService.hasSession(event.sender.id)) throw new AuthError('AUTH_REQUIRED', '请先登录');
      const actor = !options.public && !deferredAuth ? await authService.requireUser(event.sender.id, options.admin) : undefined;
      const result = await listener(event, payload, operationId);
      const outcome = result?.canceled ? 'canceled' : result?.success === false ? 'failed' : 'success';
      runtimeLogger.write(outcome === 'failed' ? 'warn' : 'info', 'operation.completed', {
        ...context, actorId: actor?.id || result?.user?.id, outcome,
        durationMs: Math.round(performance.now() - started),
        errorCode: outcome === 'failed' ? result?.errorCode || 'OPERATION_FAILED' : undefined,
      });
      return result;
    } catch (error: unknown) {
      const code = error instanceof AuthError ? error.code : 'INTERNAL_ERROR';
      const message = userFacingError(error, '操作失败，请重试或查看运行日志。');
      runtimeLogger.write(error instanceof AuthError ? 'warn' : 'error', 'operation.failed', {
        ...context, outcome: 'failed', errorCode: code, error,
        durationMs: Math.round(performance.now() - started),
      });
      if (['AUTH_REQUIRED', 'ACCOUNT_DISABLED', 'AUTH_UNAVAILABLE', 'API_RESET_FAILED'].includes(code) &&
          (!(authService instanceof RemoteAuthService) || !authService.hasSession(event.sender.id))) {
        cancelTasks(event.sender.id);
        event.sender.send('auth:required', { message });
      }
      return { success: false, errorCode: code, error: message, errorMessage: message, message };
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    show: false,
    width: 1460,
    height: 940,
    minWidth: 360,
    minHeight: 600,
    title: '视频二创助手',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.on('did-finish-load', () => runtimeLogger.write('info', 'window.loaded'));
  mainWindow.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame) runtimeLogger.write('error', 'window.load-failed', { error: { code } });
  });
  mainWindow.webContents.on('preload-error', (_event, _preloadPath, error) => {
    runtimeLogger.write('error', 'window.preload-error', { error });
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    runtimeLogger.write('error', 'window.renderer-gone', { reason: details.reason, exitCode: details.exitCode });
  });

  const isDev = process.env.NODE_ENV === 'development';
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  const senderId = mainWindow.webContents.id;
  const authorizationWatch = authService instanceof RemoteAuthService ? authService.watchSession(senderId, (error) => {
    if (mainWindow?.webContents.id === senderId && !mainWindow.webContents.isDestroyed()) {
      cancelTasks(senderId);
      runtimeLogger.write('warn', 'auth.authorization-lost', { senderId, error });
      mainWindow.webContents.send('auth:required', { message: error instanceof Error ? error.message : '授权校验失败，请重新登录' });
    }
  }) : undefined;
  mainWindow.on('focus', () => { void authorizationWatch?.check(); });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.on('closed', () => {
    cancelTasks(senderId);
    authorizationWatch?.stop();
    void authService.logout(senderId);
    runtimeLogger.write('info', 'window.closed', { senderId });
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else if (app.isPackaged || process.env.NODE_ENV !== 'development') Menu.setApplicationMenu(null);
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  app.on('second-instance', () => {
    const window = mainWindow || BrowserWindow.getAllWindows()[0];
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  // Mac 没有 NSIS 安装绑定步骤：完成专用设置后才初始化数据库、会话与业务窗口。
  if (process.platform === 'darwin' && app.isPackaged &&
      !await ensureMacAuthBinding(__dirname, app.getPath('userData'), runtimeLogger)) {
    app.quit();
    return;
  }
  imageAssetLocation = new ImageAssetLocationService(app.getPath('userData'));
  storageLocation = new StorageLocationService(app.getPath('userData'), imageAssetLocation.followsData());
  sqliteService = new LocalSQLiteManager(storageLocation.activatePending(), (error) => {
    runtimeLogger.write('warn', 'database.engine-fallback', { error, engine: 'sqlite3-wasm' });
  });
  imageAssetLocation.activatePending(storageLocation.get().directory);
  authService = createDesktopAuth(sqliteService, path.join(__dirname, '..'), __dirname, app.getPath('userData'), runtimeLogger, providerReset);
  await sqliteService.ensureInitialized();
  await recoverImageTextCleanup(sqliteService,new ImageTextAssets(imageAssetLocation.root(storageLocation.get().directory)))
    .catch(error => runtimeLogger.write('warn','image-text.cleanup-pending',{error}));
  const database = await sqliteService.getDatabaseInfo();
  runtimeLogger.write('info', 'database.ready', { engine: database.engine });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}).catch((error) => {
  runtimeLogger.write('error', 'app.startup-failed', { error });
  dialog.showErrorBox('启动失败', error instanceof AuthError && error.code === 'AUTH_CONFIG_INVALID' ?
    (process.platform === 'darwin' ? '本机连接配置损坏或无法读取，请退出应用并按 macOS 适配文档执行本机连接重置；不要删除历史、素材或知识库。\n运行日志：' + runtimeLogger.directory : error.message) : '应用初始化失败，请查看运行日志：' + runtimeLogger.directory);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// ============================================================================
// [Phase 1] IPC: 第三方短视频解析 & 大模型流式生成
// ============================================================================
handle('video:parse', async (event, payload: VideoParseRequest, operationId) => withTask(event.sender.id, async signal => {
  const result = await parseShortVideoLink({ ...payload, ...(() => { const config = localProviders.read(); return ['yaoan', 'linkdigest'].includes(config.videoParserProvider || '') || config.videoParserEndpoint ?
      { apiKey: config.videoParserApiKey, apiEndpoint: config.videoParserEndpoint, apiOptions: config.videoParserOptions, apiProvider: config.videoParserProvider, linkDigestMaxCredits: config.linkDigestMaxCredits } : {}; })() }, error => runtimeLogger.write('error', 'service.video-failed', { operationId, error }), signal);
  signal.throwIfAborted(); return result;
}));

handle('llm:test-connection', async (event, _ignoredRendererConfig: unknown, operationId) => withTask(event.sender.id, async signal => {
  const result = await testLLMConnection(storedLlmConfig(), error => runtimeLogger.write('error', 'service.llm-connection-failed', { operationId, error }), signal);
  signal.throwIfAborted(); return result;
}));

registerImageTextHandlers({ handle, withTask, database: () => sqliteService,
  directory: () => imageAssetLocation.root(storageLocation.get().directory), assetLocation: () => imageAssetLocation, dataDirectory: () => storageLocation.get().directory, providers: localProviders, window: () => mainWindow, onCleanupError: error => runtimeLogger.write('warn','image-text.cleanup-pending',{error}),
  onCheck: (targetId, kind, passed) => runtimeLogger.write('info', 'image-text.check', { targetId, kind, outcome: passed ? 'success' : 'failed' }) });

handle('providers:get', async () => ({ success: true, config: localProviders.publicSettings() }));
handle('providers:reset', async () => ({ success: true, config: localProviders.reset() }));
handle('providers:save', async (_event, input) => ({ success: true, config: localProviders.save(input) }));
handle('providers:save-module', async (_event, input: ProviderModuleInput) => ({ success: true, config: localProviders.saveModule(input.module, input.config) }));
handle('providers:test-module', async (event, input: ProviderModuleInput & { rawInput?: string }) => withTask(event.sender.id, async signal => {
  const config = localProviders.prepareModule(input.module, input.config);
  return testProviderConnection(input.module, config, input.rawInput, signal);
}));

handle('llm:generate-stream', async (event, payload: LLMGenerateRequest, operationId) => withTask(event.sender.id, async signal => {
  const sender = event.sender;
  try {
    const onChunk = (chunk: string) => {
      signal.throwIfAborted();
      if (!sender.isDestroyed()) sender.send('llm:stream-chunk', { requestId: payload.requestId, chunk });
    };
    // 只使用本机加密保存的配置，忽略界面传入的 config，避免绕过 HTTPS 校验或改写请求目标。
    const fullText = await streamGenerateScript({ ...payload, config: storedLlmConfig() }, onChunk, signal);
    signal.throwIfAborted();
    await authService.requireUser(sender.id);
    signal.throwIfAborted();
    if (!sender.isDestroyed()) sender.send('llm:stream-done', { requestId: payload.requestId, fullText });
    return { success: true, fullText };
  } catch (err: unknown) {
    runtimeLogger.write('error', 'service.llm-generation-failed', { operationId, error: err });
    const errorMessage = signal.aborted ? '任务已取消' : userFacingError(err, '生成脚本失败，请重试或检查模型接口配置。');
    if (!signal.aborted && !sender.isDestroyed()) sender.send('llm:stream-error', { requestId: payload.requestId, error: errorMessage });
    if (err instanceof AuthError) throw err;
    return { success: false, error: errorMessage };
  }
}));

// ============================================================================
// [Phase 2] IPC: SQLite 历史记录保存、读取与管理
// ============================================================================
handle('db:history:list', async (_event, filter?: HistoryQueryFilter) => {
  const records = await sqliteService.listRecords(filter);
  return { success: true, records };
});

handle('db:history:save', async (_event, record: DBHistoryRecord) => {
  const saved = await sqliteService.upsertRecord(record);
  return { success: true, record: saved };
});

handle('db:history:delete', async (_event, id: string) => {
  const ok = await sqliteService.deleteRecord(id);
  return { success: ok };
});

handle('storage:get', () => ({ success: true, location: storageLocation.get() }));
handle('storage:choose', async () => {
  if (!mainWindow) return { success: false, error: '窗口尚未就绪' };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择历史记录与公司知识库的存储地址',
    defaultPath: storageLocation.get().pendingDirectory || storageLocation.get().directory,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) return { success: true, canceled: true };
  return { success: true, location: storageLocation.schedule(result.filePaths[0]) };
});

handle('db:history:info', async () => {
  const info = await sqliteService.getDatabaseInfo();
  return { success: true, info };
});

handle('db:history:open-folder', async () => {
  const info = await sqliteService.getDatabaseInfo();
  if (info.dbPath) {
    shell.showItemInFolder(info.dbPath);
    return { success: true, dbPath: info.dbPath };
  }
  return { success: false };
});

// ============================================================================
// 行业热点与 AI 选题分析
// ============================================================================
handle('trending:fetch', async (event, payload?: { platform?: 'all' | TrendingPlatform; force?: boolean }) => withTask(event.sender.id, async signal => {
  const platform = payload?.platform || 'all';
  if (platform !== 'all' && !TRENDING_PLATFORMS.includes(platform)) throw new Error('不支持该热点平台。');
  const result = platform === 'all' ? await getAllPlatformHotspots(signal, payload?.force === true) : await getPlatformHotspots(platform, signal, payload?.force === true);
  return { success: true, ...result };
}));

handle('trending:analyze-profile', async (event, payload: { docSnippets: string[]; keywords: string[] }) => withTask(event.sender.id, async signal => {
  const config = storedLlmConfig();
  const profile = await analyzeProfileWithLLM(config, payload.docSnippets || [], payload.keywords || [], signal);
  return { success: true, profile };
}));

handle('trending:rank', async (event, payload: { profile: IndustryProfile; candidates: HotspotItem[] }) => withTask(event.sender.id, async signal => {
  const config = storedLlmConfig();
  const ranked = await rankHotspotsWithLLM(config, payload.profile, payload.candidates || [], signal);
  return { success: true, ranked };
}));

handle('system:open-external', async (_event, url: string) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
    return { success: true };
  }
  return { success: false, error: '链接格式无效' };
}, { public: true });

// ============================================================================
// [Phase 3] IPC: 本地知识库文件读取解析 (pdf-parse / mammoth / utf-8) 与持久化
// ============================================================================
handle('kb:list', async () => {
  const docs = await sqliteService.listKnowledgeDocs();
  return { success: true, docs };
});

handle('kb:select-and-parse-files', async () => {
  if (!mainWindow) return { success: false, docs: [] };
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: '选择知识库文档',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: '知识库文档（PDF、Word、文本、表格）',
        extensions: ['pdf', 'docx', 'txt', 'md', 'csv', 'json'],
      },
    ],
  });

  if (canceled || !filePaths || filePaths.length === 0) {
    return { success: false, canceled: true, docs: [] };
  }

  const savedDocs = [];
  for (const fp of filePaths) {
    const parsed = await parseLocalKnowledgeFile(fp);
    const saved = await sqliteService.upsertKnowledgeDoc({
      id: `kb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: parsed.name,
      filePath: parsed.filePath,
      fileType: parsed.fileType,
      sizeBytes: parsed.sizeBytes,
      uploadedAt: new Date().toISOString(),
      contentSnippet: parsed.contentSnippet,
      fullContent: parsed.fullContent,
      charCount: parsed.charCount,
      enabled: true,
    });
    savedDocs.push(saved);
  }

  return { success: true, docs: savedDocs };
});

handle(
  'kb:parse-buffer',
  async (
    _event,
    payload: { name: string; sizeBytes: number; base64Data: string }
  ) => {
    const buffer = Buffer.from(payload.base64Data, 'base64');
    const parsed = await parseKnowledgeBuffer({
      name: payload.name,
      sizeBytes: payload.sizeBytes,
      buffer,
    });
    const saved = await sqliteService.upsertKnowledgeDoc({
      id: `kb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: parsed.name,
      filePath: parsed.filePath,
      fileType: parsed.fileType,
      sizeBytes: parsed.sizeBytes,
      uploadedAt: new Date().toISOString(),
      contentSnippet: parsed.contentSnippet,
      fullContent: parsed.fullContent,
      charCount: parsed.charCount,
      enabled: true,
    });
    return { success: true, doc: saved };
  }
);

handle('kb:toggle', async (_event, payload: { id: string; enabled: boolean }) => {
  const ok = await sqliteService.toggleKnowledgeDoc(payload.id, payload.enabled);
  return { success: ok };
});

handle('kb:delete', async (_event, id: string) => {
  const ok = await sqliteService.deleteKnowledgeDoc(id);
  return { success: ok };
});

// ============================================================================
// IPC: 本地导出文件（支持 TXT / Word 兼容文档导出）
// ============================================================================
handle(
  'file:export',
  async (
    _event,
    payload: { defaultFilename: string; content: string; format: 'txt' | 'doc' }
  ) => {
    if (!mainWindow) {
      return { success: false, error: '主窗口未就绪' };
    }
    const filters =
      payload.format === 'doc'
        ? [{ name: '文档（.doc）', extensions: ['doc'] }]
        : [{ name: '纯文本文件 (.txt)', extensions: ['txt'] }];

    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出二创脚本',
      defaultPath: payload.defaultFilename,
      filters,
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    await fs.writeFile(filePath, payload.content, 'utf-8');
    return { success: true, filePath };
  }
);

// 登录会话仅保存在主进程中，并绑定实际发起请求的窗口。
handle('auth:status', async (event) => ({ ...await authService.status(event.sender.id), mode: authService instanceof RemoteAuthService ? 'remote' : 'local' }), { public: true });
handle('auth:setup', async (event, input) => ({ success: true,
  user: await authService.setup(event.sender.id, input.password, input.displayName) }), { public: true });
handle('auth:login', async (event, input) => {
  cancelTasks(event.sender.id);
  return { success: true, user: await authService.login(event.sender.id, input.username, input.password) };
}, { public: true });
handle('auth:logout', async (event) => { cancelTasks(event.sender.id); await authService.logout(event.sender.id); return { success: true }; }, { public: true });
handle('auth:verify-active', async (event) => ({ success: true, user: await authService.requireUser(event.sender.id) }));
handle('auth:users', async (event) => ({ success: true, users: await authService.listUsers(event.sender.id) }), { admin: true });
handle('auth:create-user', async (event, input) => ({ success: true, user: await authService.createUser(event.sender.id, input) }), { admin: true });
handle('auth:set-active', async (event, input) => {
  await authService.setActive(event.sender.id, input.userId, input.active); return { success: true };
}, { admin: true });
handle('auth:delete-user', async (event, input) => {
  await authService.deleteUser(event.sender.id, input.userId); return { success: true };
}, { admin: true });
handle('auth:reset-password', async (event, input) => {
  await authService.resetPassword(event.sender.id, input.userId, input.password); return { success: true };
}, { admin: true });
handle('runtime:open-log-folder', async () => {
  await fs.mkdir(runtimeLogger.directory, { recursive: true });
  const error = await shell.openPath(runtimeLogger.directory);
  if (error) throw new Error('无法打开运行日志目录');
  return { success: true };
});
handle('runtime:report-error', (_event, payload) => {
  if (payload?.kind !== 'error' && payload?.kind !== 'unhandled-rejection') {
    throw new Error('异常类型无效');
  }
  runtimeLogger.write('error', 'renderer.' + payload.kind, { error: payload });
  return { success: true };
}, { public: true });
app.on('before-quit', () => {
  try { sqliteService?.close(); }
  catch (error) { runtimeLogger.write('error', 'database.close-failed', { error }); }
  runtimeLogger.write('info', 'app.stopping');
});
