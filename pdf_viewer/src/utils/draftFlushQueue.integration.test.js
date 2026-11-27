import { readWorkspaceAppAst } from '../testUtils/workspaceAppSource';



import generate from '@babel/generator';
import { createPageAnnotationIndex, getPageAnnotations } from './pageAnnotationIndex';
import { prepareExportDraft } from './exportDraftCheckpoint';

const ast = readWorkspaceAppAst();
const app = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AppContent');
const handler = app.body.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : [])
  .find(node => node.id.name === 'flushAnnotationDraft').init.arguments[0];
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

function harness() {
  const writes = [];
  const context = {
    isElectron: () => false, annotationDraftDirtyRef: { current: true }, currentPdfDraftInfoRef: { current: { fingerprint: 'same' } },
    pdfFile: { name: 'same.pdf' }, pdfFileName: 'same', annotations: [{ id: 'a', page: 1, text: '1' }],
    localAnnotationDraftPendingSinceRef: { current: null }, getCurrentProjectContext: () => ({}), getCurrentProjectDraftFileInfo: value => value,
    batchSequenceDraftState: null, currentPageForDraftRef: { current: 1 }, scale: 1, totalPages: 1,
    annotationEditSessionRef: { current: 'session' }, annotationEditRevisionRef: { current: 1 },
    annotationDraftDirtyPageVersionsRef: { current: new Map([[1, 1]]) },
    localAnnotationDraftFullCheckpointVersionRef: { current: 1 }, localAnnotationDraftInitializedRef: { current: false },
    localAnnotationDraftCompletedFullVersionRef: { current: 0 }, cloudAnnotationDraftGenerationRef: { current: 1 },
    latestAnnotationDraftRef: { current: null }, annotationDraftSaveInFlightRef: { current: null },
    getPageAnnotations, saveEmergencyAnnotationDraft: jest.fn(), scheduleCloudAnnotationDraftSave: jest.fn(),
    draftSaveHealthRef: { current: { started: jest.fn(), saved: jest.fn(), failed: jest.fn() } },
    annotationDraftSaveErrorShownRef: { current: false }, message: { error: jest.fn() },
    window: {},
    saveLocalAnnotationDraftOffMainThread: request => new Promise(resolve => { writes.push({ request, resolve }); }),
  };
  const flush = () => {
    context.annotationPageIndex = createPageAnnotationIndex(context.annotations);
    return new Function(...Object.keys(context), `return (${generate(handler).code});`)(...Object.values(context))();
  };
  const acknowledge = index => writes[index].resolve({ annotationCount: 1, savedAt: 'now' });
  return { context, writes, flush, acknowledge };
}

beforeEach(() => jest.useFakeTimers('modern'));
afterEach(() => jest.useRealTimers());

test('an existing flush waits for the newer pending snapshot, then settles when new requests stop', async () => {
  const { context, writes, flush, acknowledge } = harness();
  let done = false;
  const first = flush().then(() => { done = true; });
  context.annotations = [{ id: 'a', page: 1, text: '2' }];
  const next = flush();
  expect(writes).toHaveLength(1);
  acknowledge(0); await settle();
  expect(writes).toHaveLength(2);
  expect(done).toBe(false);
  acknowledge(1); await first; await next;
  expect(done).toBe(true);
  expect(context.annotationDraftSaveInFlightRef.current).toBeNull();
});

test('continuously renewed snapshots extend the original flush beyond each individual save, while export stops waiting at 180s', async () => {
  const { context, writes, flush, acknowledge } = harness();
  let originalDone = false;
  const original = flush().then(() => { originalDone = true; });
  const warning = jest.fn();
  const checkpoint = prepareExportDraft(flush, { onWarning: warning });
  await settle();
  for (let index = 0; index < 13; index++) {
    context.annotations = [{ id: 'a', page: 1, text: String(index + 2) }];
    flush();
    jest.advanceTimersByTime(14000); await settle();
    acknowledge(index); await settle();
  }
  expect(writes).toHaveLength(14);
  expect(originalDone).toBe(false);
  expect((await checkpoint).status).toBe('timed-out');
  expect(warning).toHaveBeenCalledTimes(1);
  // Stopping new updates allows the save chain to finish normally.
  acknowledge(13); await original;
  expect(originalDone).toBe(true);
});
