import { randomUUID } from 'node:crypto';
import type { RuntimeLogDetails, RuntimeLogger } from './runtimeLogger';

export interface ReferenceDiagnosticOptions {
  logger?: Pick<RuntimeLogger, 'write'>;
  operationId?: string;
}

// 诊断环节只取固定白名单，不把用户传入的台词、地址或其他业务字段当作日志标签。
const ACTIONS = new Set([
  'state', 'consent', 'assets.import', 'assets.remove', 'assets.record', 'asset.preview',
  'history.list', 'project.create', 'project.preview', 'project.export',
  'voice.enroll', 'voice.status', 'voice.preview', 'shot.update', 'shot.audio', 'shot.frame', 'shot.confirm',
  'shot.submit', 'shot.poll', 'shot.adopt', 'shot.download', 'capabilities', 'consent.get', 'consent.set',
  'recording.start', 'recording.stop', 'shot.submit.batch', 'preview.audio', 'preview.video', 'preview.image',
]);
export function referenceDiagnosticAction(value: unknown): string {
  return typeof value === 'string' && ACTIONS.has(value) ? value : 'unknown';
}

export function createReferenceDiagnostics(options: ReferenceDiagnosticOptions = {}) {
  const operationId = typeof options.operationId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(options.operationId)
    ? options.operationId : randomUUID();
  const write = (level: 'info' | 'warn' | 'error', event: string, details: RuntimeLogDetails = {}) => {
    // 日志故障不能改变收费请求结果或触发重试；正文、媒体与凭据不进入此入口。
    try { options.logger?.write(level, event, { ...details, channel: 'ref-video:action', operationId }); } catch { /* 诊断失败不影响业务。 */ }
  };
  const failure = (event: string, kind: string, error: unknown, errorCode = 'REFERENCE_OPERATION_FAILED', durationMs?: number) => {
    const canceled = error instanceof Error && error.name === 'AbortError';
    write(canceled ? 'info' : 'error', event, { kind, error, errorCode, outcome: canceled ? 'canceled' : 'failed', durationMs });
  };
  return { operationId, enabled: Boolean(options.logger), write, failure };
}
