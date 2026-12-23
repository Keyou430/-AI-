const DIAGNOSTIC_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function withDiagnostic(message: string, operationId?: unknown): string {
  return typeof operationId === 'string' && DIAGNOSTIC_ID.test(operationId) ? message + '（诊断编号：' + operationId + '）' : message;
}

export async function reportReferenceFailure(operation: string, error: unknown, fallback = '操作失败，请查看运行日志。', mediaErrorCode?: number): Promise<string> {
  const value = error && typeof error === 'object' ? error as { name?: string; stack?: string; message?: string; operationId?: unknown } : {};
  const message = typeof value.message === 'string' && value.message ? value.message : fallback;
  // 主进程已记录的错误直接复用编号，避免重复上报同一模型异常。
  if (typeof value.operationId === 'string' && DIAGNOSTIC_ID.test(value.operationId)) return withDiagnostic(message, value.operationId);
  try {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    // 只传类型与堆栈位置行，不传 error.message、媒体地址、事件对象或用户输入。
    const newline = String.fromCharCode(10);
    const stack = typeof value.stack === 'string' ? value.stack.split(newline).filter(line => line.trimStart().startsWith('at ')).slice(0, 12).join(newline) : undefined;
    const response = await api?.reportRuntimeError({ kind: 'error', referenceOperation: operation, name: value.name, stack, mediaErrorCode });
    return withDiagnostic(message, response?.operationId);
  } catch { return message; }
}

export function reportReferenceMediaFailure(kind: 'audio' | 'video' | 'image', code?: number): Promise<string> {
  const label = kind === 'audio' ? '音频' : kind === 'video' ? '视频' : '图片';
  const message = label + '预览加载失败，请检查媒体格式或查看运行日志。';
  return reportReferenceFailure('preview.' + kind, new Error(message), message, code);
}
