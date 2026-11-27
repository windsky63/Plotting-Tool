import { withDeadline } from './promiseDeadline';

export const EXPORT_DRAFT_TIMEOUT_MS = 180000;

export async function prepareExportDraft(saveDraft, {
  timeoutMs = EXPORT_DRAFT_TIMEOUT_MS, onStatus = () => {}, onWarning = () => {},
  onDiagnostic = () => {}, now = Date.now,
} = {}) {
  const diagnostic = { status: 'saving', startedAt: now(), timeoutMs };
  onDiagnostic({ ...diagnostic });
  onStatus(`正在备份草稿，最多等待 ${Math.ceil(timeoutMs / 1000)} 秒`);
  try {
    const result = await withDeadline(Promise.resolve().then(saveDraft), timeoutMs, '导出前草稿备份超时');
    diagnostic.status = result ? 'saved' : 'unconfirmed';
  } catch (error) {
    diagnostic.status = error.code === 'DEADLINE_EXCEEDED' ? 'timed-out' : 'failed';
    diagnostic.error = error.message || String(error);
  }
  diagnostic.finishedAt = now();
  diagnostic.durationMs = diagnostic.finishedAt - diagnostic.startedAt;
  onDiagnostic({ ...diagnostic });
  if (diagnostic.status !== 'saved') {
    onWarning(diagnostic.status === 'timed-out'
      ? '草稿备份超时，正在继续导出。请确认下载完成后再关闭页面。'
      : '草稿备份未确认，正在继续导出。请确认下载完成后再关闭页面。');
  }
  return diagnostic;
}
