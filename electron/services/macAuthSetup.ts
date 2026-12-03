import { BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { AuthError } from './authError';
import { getMacBindingState, saveMacAuthBinding } from './macAuthBinding';
import type { RuntimeLogger } from './runtimeLogger';

let setupInProgress = false;

function setupHtml(nonce: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>首次连接设置</title><style nonce="${nonce}">
body{font:15px -apple-system,BlinkMacSystemFont,sans-serif;margin:32px;color:#1f2937}h1{font-size:21px}label{display:block;margin:24px 0 8px}input{box-sizing:border-box;width:100%;padding:10px;border:1px solid #9ca3af;border-radius:6px;font:inherit}p{color:#4b5563;line-height:1.5}.error{color:#b91c1c;min-height:22px}.actions{display:flex;gap:10px;justify-content:flex-end}button{padding:9px 16px;border:1px solid #9ca3af;border-radius:6px;background:white;font:inherit}button[type=submit]{background:#2563eb;color:white;border-color:#2563eb}button:disabled{opacity:.6}
</style></head><body><h1>首次连接设置</h1><p>请输入管理员提供的授权服务 HTTPS 根地址。</p>
<form id="form" novalidate><label for="url">授权服务地址</label><input id="url" type="text" autocomplete="url" placeholder="https://example.com" required><p id="error" class="error" role="alert"></p><div class="actions"><button type="button" id="cancel">取消</button><button type="submit" id="submit">验证并继续</button></div></form>
<script nonce="${nonce}">
const form=document.getElementById('form'), input=document.getElementById('url'), error=document.getElementById('error'), submit=document.getElementById('submit');
form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;error.textContent='';try{const result=await window.macAuthSetup.submit(input.value);if(!result.ok)error.textContent=result.message;}catch{error.textContent='连接设置失败，请重试';}finally{submit.disabled=false;}});
document.getElementById('cancel').addEventListener('click',()=>{void window.macAuthSetup.cancel();});
</script></body></html>`;
}

// 仅允许服务定义的固定错误文案出现在页面，不透传任意异常或上游响应。
function safeError(error: unknown): string {
  const messages: Record<string, string> = {
    AUTH_CONFIG_INVALID: '授权服务地址必须使用 HTTPS 根地址',
    AUTH_BINDING_TIMEOUT: '授权服务探测超时',
    AUTH_BINDING_PROBE_FAILED: '授权服务验证失败，请检查地址和服务状态',
    AUTH_BINDING_EXISTS: '授权绑定已存在，不能覆盖',
    AUTH_BINDING_WRITE_FAILED: '授权绑定保存失败，请检查权限',
  };
  return error instanceof AuthError && Object.hasOwn(messages, error.code) ? messages[error.code] : '连接设置失败，请重试';
}

export async function ensureMacAuthBinding(configDirectory: string, deviceDirectory: string, logger?: Pick<RuntimeLogger, 'write'>): Promise<boolean> {
  if (getMacBindingState(configDirectory, deviceDirectory) === 'ready') return true;
  if (setupInProgress) throw new Error('授权连接设置正在进行');
  setupInProgress = true;
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const nonce = randomBytes(24).toString('base64');
      let window: BrowserWindow;
      try {
        window = new BrowserWindow({
          title: '首次连接设置', width: 520, height: 400, useContentSize: true, resizable: false, show: false,
          webPreferences: {
            preload: path.join(__dirname, '../macAuthSetupPreload.js'),
            sandbox: true, contextIsolation: true, nodeIntegration: false,
            partition: `mac-auth-setup-${randomBytes(16).toString('hex')}`,
          },
        });
      } catch (error) { reject(error); return; }
      const controller = new AbortController();
      let finished = false;
      let busy = false;
      let cancelled = false;
      let committed = false;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      let bindRegistered = false;
      let cancelRegistered = false;
      const log = (event: string) => { try { logger?.write('info', event); } catch { /* 日志故障不影响连接设置。 */ } };
      const validSender = (event: IpcMainInvokeEvent) => !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
      const finish = (success: boolean) => {
        if (finished) return;
        finished = true;
        if (!success) controller.abort();
        if (closeTimer) clearTimeout(closeTimer);
        ipcMain.removeListener('mac-setup:bind', acknowledge);
        if (bindRegistered) ipcMain.removeHandler('mac-setup:bind');
        if (cancelRegistered) ipcMain.removeHandler('mac-setup:cancel');
        log(success ? 'auth.setup-completed' : 'auth.setup-cancelled');
        resolve(success);
        if (!window.isDestroyed()) window.destroy();
      };
      // 收到 preload 的确认后才关闭，确保 invoke 的成功响应已送达渲染进程。
      const acknowledge = (event: Electron.IpcMainEvent) => {
        if (committed && validSender(event)) finish(true);
      };
      const cancel = () => {
        if (finished) return;
        if (committed) { if (window.isDestroyed()) finish(true); return; }
        cancelled = true;
        controller.abort();
        if (!busy) finish(false);
      };
      window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      window.webContents.session.setPermissionCheckHandler(() => false);
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('will-redirect', event => event.preventDefault());
      window.webContents.once('did-finish-load', () => { if (!finished) { log('auth.setup-ready'); window.show(); } });
      window.webContents.on('render-process-gone', cancel);
      window.on('closed', cancel);
      try {
        ipcMain.on('mac-setup:bind', acknowledge);
        ipcMain.handle('mac-setup:bind', async (event, rawUrl: unknown) => {
          if (!validSender(event) || finished || cancelled || committed) return { ok: false, message: '连接设置不可用' };
          if (busy) return { ok: false, message: '正在验证，请稍候' };
          busy = true;
          try {
            await saveMacAuthBinding(deviceDirectory, rawUrl, { signal: controller.signal });
            // 原子提交一旦成功，即使取消恰好到达，也必须报告成功并保留绑定。
            committed = true;
            if (window.isDestroyed()) finish(true);
            else closeTimer = setTimeout(() => finish(true), 1000);
            return { ok: true };
          } catch (error) {
            if (cancelled) finish(false);
            return { ok: false, message: safeError(error) };
          } finally { busy = false; }
        });
        bindRegistered = true;
        ipcMain.handle('mac-setup:cancel', event => { if (validSender(event)) cancel(); });
        cancelRegistered = true;
        void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(setupHtml(nonce))}`).catch(() => finish(false));
      } catch (error) {
        // 只移除本窗口注册的处理器；注册失败也要销毁窗口。
        finished = true;
        controller.abort();
        ipcMain.removeListener('mac-setup:bind', acknowledge);
        if (bindRegistered) ipcMain.removeHandler('mac-setup:bind');
        if (cancelRegistered) ipcMain.removeHandler('mac-setup:cancel');
        if (!window.isDestroyed()) window.destroy();
        reject(error);
      }
    });
  } finally { setupInProgress = false; }
}
