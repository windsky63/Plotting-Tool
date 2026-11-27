import { prepareExportDraft } from './exportDraftCheckpoint';

const originalWorker = window.Worker;
const originalIndexedDb = window.indexedDB;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const advance = async ms => { await settle(); jest.advanceTimersByTime(ms); await settle(); };
beforeEach(() => jest.useFakeTimers('modern'));
afterEach(() => {
  window.Worker = originalWorker;
  Object.defineProperty(window, 'indexedDB', { configurable: true, value: originalIndexedDb });
  jest.useRealTimers();
});

test.each([
  ['unavailable', 'open'], ['constructor-error', 'open'], ['unavailable', 'transaction'],
])('storage that never replies with worker=%s at %s reproduces the unbounded fallback, now guarded', async (workerMode, stallAt) => {
  window.Worker = workerMode === 'unavailable' ? undefined : class { constructor() { throw new Error('worker blocked'); } };
  const open = jest.fn(() => {
    const request = {};
    if (stallAt === 'transaction') Promise.resolve().then(() => {
      request.result = { transaction: () => ({ objectStore: () => ({ get: () => ({}) }) }) };
      request.onsuccess();
    });
    return request;
  });
  Object.defineProperty(window, 'indexedDB', { configurable: true, value: { open } });
  let store, worker;
  jest.isolateModules(() => {
    store = require('./annotationDraftStore');
    worker = require('./annotationDraftPersistenceWorker');
  });
  const draft = { fileInfo: { fingerprint: 'stall' }, annotations: [{ id: 'a', page: 1 }] };
  // Directly execute the real storage fallback that previously had no limit.
  let originalSettled = false;
  store.saveLatestAnnotationDraft(draft).then(() => { originalSettled = true; }, () => { originalSettled = true; });
  await advance(180000);
  expect(originalSettled).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  const guarded = worker.saveLocalAnnotationDraftOffMainThread(draft);
  const rejected = expect(guarded).rejects.toThrow('本机草稿保存超时');
  await advance(180000);
  await rejected;
});

test('a quiet worker already times out; it is not by itself an infinite frontend wait', async () => {
  window.Worker = class { postMessage() {} terminate() {} };
  let worker;
  jest.isolateModules(() => { worker = require('./annotationDraftPersistenceWorker'); });
  const rejected = expect(worker.saveLocalAnnotationDraftOffMainThread({
    fileInfo: { fingerprint: 'quiet' }, annotations: [{ id: 'a', page: 1 }],
  })).rejects.toThrow('后台草稿保存超时');
  await advance(15000);
  await rejected;
  worker.disposeAnnotationDraftWorker();
});

test('the export deadline bounds even an existing or repeatedly chained save promise', async () => {
  const warning = jest.fn(), diagnostic = jest.fn();
  const result = prepareExportDraft(() => new Promise(() => {}), { onWarning: warning, onDiagnostic: diagnostic });
  await advance(179999);
  expect(warning).not.toHaveBeenCalled();
  await advance(1);
  expect(await result).toMatchObject({ status: 'timed-out', durationMs: 180000 });
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('草稿备份超时，正在继续导出'));
  expect(diagnostic.mock.calls.at(-1)[0].status).toBe('timed-out');
});

test.each(['success', 'failure', 'unconfirmed'])('checkpoint %s resolves promptly and clears its deadline', async outcome => {
  const warning = jest.fn();
  const result = await prepareExportDraft(() => outcome === 'failure'
    ? Promise.reject(new Error('quota')) : Promise.resolve(outcome === 'success' ? { savedAt: 'now' } : null), { onWarning: warning });
  expect(result.status).toBe({ success: 'saved', failure: 'failed', unconfirmed: 'unconfirmed' }[outcome]);
  expect(warning).toHaveBeenCalledTimes(outcome === 'success' ? 0 : 1);
  expect(jest.getTimerCount()).toBe(0);
});

test('a late failure after timeout does not produce a second export result or warning', async () => {
  let fail;
  const promise = new Promise((resolve, reject) => { fail = reject; });
  const warning = jest.fn(), diagnostic = jest.fn();
  const result = prepareExportDraft(() => promise, { onWarning: warning, onDiagnostic: diagnostic });
  await advance(180000);
  expect((await result).status).toBe('timed-out');
  fail(new Error('late disk error'));
  await Promise.resolve();
  expect(warning).toHaveBeenCalledTimes(1);
  expect(diagnostic).toHaveBeenCalledTimes(2);
});
