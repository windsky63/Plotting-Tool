import { readWorkspaceAppAst } from '../testUtils/workspaceAppSource';



import generate from '@babel/generator';
import { prepareExportDraft } from './exportDraftCheckpoint';
import { getPdfExportProgress } from './pdfExportProgress';
import { downloadBlob } from './downloadBlob';

const ast = readWorkspaceAppAst();
const app = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AppContent');
const handler = app.body.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : [])
  .find(node => node.id.name === 'handleExportPDF').init;
const settle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };

let click;
beforeEach(() => {
  jest.useFakeTimers('modern');
  URL.createObjectURL = jest.fn(() => 'blob:export-test');
  URL.revokeObjectURL = jest.fn();
  click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

function makeExport() {
  const progress = [];
  const context = {
    window: { dispatchEvent: jest.fn() }, CustomEvent, document,
    URL: { createObjectURL: jest.fn(() => 'blob:export-test'), revokeObjectURL: jest.fn() },
    pdfFile: { size: 10 }, pdfArrayBuffer: null, pdfFileName: 'drawing', totalPages: 1,
    annotations: [{ id: 'a', page: 1 }], isElectron: () => false, pdfOpenRequestRef: { current: 1 },
    markAnnotationDraftDirty: jest.fn(), flushAnnotationDraft: jest.fn(() => new Promise(() => {})),
    prepareExportDraft, getPdfExportProgress, downloadBlob,
    publishPdfExportProgress: value => progress.push(value),
    generateAnnotatedPDFBytes: jest.fn(async (images, metadata, report) => {
      report({ phase: 'loading' });
      return new Uint8Array([1, 2]);
    }),
    latestCloudAnnotationDraftRef: { current: null },
    logLayoutQualityFinalization: jest.fn(), logAnnotationSnapshot: jest.fn(),
    message: { warning: jest.fn(), info: jest.fn(), success: jest.fn(), error: jest.fn() },
  };
  return { context, progress, run: new Function(...Object.keys(context), `return (${generate(handler).code});`)(...Object.values(context)) };
}

test('actual export waits at most 180 seconds for a hung draft, then downloads and releases the lock', async () => {
  const { context, progress, run } = makeExport();
  const pending = run('editable');
  await settle();
  expect(progress.at(-1)).toMatchObject({ percent: 0, status: '正在备份草稿，最多等待 180 秒' });
  expect(context.window.__pdfExportInProgress).toBe(true);
  jest.advanceTimersByTime(179999); await settle();
  expect(context.generateAnnotatedPDFBytes).not.toHaveBeenCalled();
  expect(context.message.warning).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1); await settle();
  expect(context.message.warning).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('草稿备份超时，正在继续导出') }));
  // Drive the existing UI-yield/download delays, without waiting in real time.
  for (let i = 0; i < 4; i++) { jest.advanceTimersByTime(250); await settle(); }
  await pending;
  expect(context.generateAnnotatedPDFBytes).toHaveBeenCalledTimes(1);
  expect(click).toHaveBeenCalledTimes(1);
  expect(progress.at(-1)).toMatchObject({ percent: 100, done: true });
  expect(context.window.__pdfExportInProgress).toBe(false);
  expect(context.window.__lastPdfExportDraftCheckpoint).toMatchObject({ status: 'timed-out', durationMs: 180000 });
  expect(context.message.error).not.toHaveBeenCalled();
});

test('switching documents during a draft wait stops the stale export and releases its lock', async () => {
  const { context, run } = makeExport();
  const pending = run('editable');
  await settle();
  context.pdfOpenRequestRef.current++;
  jest.advanceTimersByTime(180000); await settle();
  await pending;
  expect(context.generateAnnotatedPDFBytes).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
  expect(context.window.__pdfExportInProgress).toBe(false);
  expect(context.message.error).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('图纸已切换') }));
});
