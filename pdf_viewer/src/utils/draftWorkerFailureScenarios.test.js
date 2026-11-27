const originalWorker = window.Worker;
let api, workers, fallback;
const draft = () => ({ fileInfo: { fingerprint: 'scenario', recoveryUserKey: 'test' }, annotations: [{ id: 'a', page: 1 }] });
const reply = (worker, index = 0) => worker.onmessage({ data: {
  requestId: worker.postMessage.mock.calls[index][0].requestId, ok: true, result: { annotationCount: 1 },
} });
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const load = () => jest.isolateModules(() => { api = require('./annotationDraftPersistenceWorker'); });

beforeEach(() => {
  jest.useFakeTimers('modern');
  workers = [];
  fallback = jest.fn(async () => ({ annotationCount: 1 }));
  jest.doMock('./annotationDraftStore', () => ({ saveLatestAnnotationDraft: fallback }));
  window.Worker = class {
    constructor() { this.postMessage = jest.fn(); this.terminate = jest.fn(); workers.push(this); }
  };
});
afterEach(() => {
  api?.disposeAnnotationDraftWorker(); api?.releaseIdleDraftWorker();
  jest.dontMock('./annotationDraftStore');
  window.Worker = originalWorker; jest.useRealTimers();
});

test('one worker runtime error permanently selects the fallback for this loaded module', async () => {
  load();
  const first = api.saveLocalAnnotationDraftOffMainThread(draft());
  const rejected = expect(first).rejects.toThrow('后台草稿保存线程异常');
  workers[0].onerror();
  await rejected;
  await api.saveLocalAnnotationDraftOffMainThread(draft());
  expect(fallback).toHaveBeenCalledTimes(1);
  expect(workers).toHaveLength(1);
  api.releaseIdleDraftWorker();
  await api.saveLocalAnnotationDraftOffMainThread(draft());
  expect(fallback).toHaveBeenCalledTimes(2);
  expect(workers).toHaveLength(1);
  // A freshly loaded page/module removes the sticky failure flag.
  load();
  const next = api.saveLocalAnnotationDraftOffMainThread(draft());
  expect(workers).toHaveLength(2);
  reply(workers[1]); await next;
});

test('a constructor failure is not retried on every subsequent save', async () => {
  const create = jest.fn(() => { throw new Error('worker script blocked'); });
  window.Worker = create;
  load();
  await api.saveLocalAnnotationDraftOffMainThread(draft());
  await api.saveLocalAnnotationDraftOffMainThread(draft());
  expect(create).toHaveBeenCalledTimes(1);
  expect(fallback).toHaveBeenCalledTimes(2);
});

test('a postMessage clone error rejects promptly and does not permanently disable workers', async () => {
  load();
  // Install a throwing postMessage on the first created worker.
  const BaseWorker = window.Worker;
  window.Worker = class extends BaseWorker {
    constructor() { super(); this.postMessage.mockImplementationOnce(() => { throw new DOMException('cannot clone', 'DataCloneError'); }); }
  };
  await expect(api.saveLocalAnnotationDraftOffMainThread(draft())).rejects.toThrow('cannot clone');
  expect(fallback).not.toHaveBeenCalled();
  const next = api.saveLocalAnnotationDraftOffMainThread(draft());
  reply(workers[0], 1); await next;
  expect(workers).toHaveLength(1);
});

test('a missing reply times out but holds the worker alive until an actual write acknowledgement', async () => {
  load();
  const pending = api.saveLocalAnnotationDraftOffMainThread(draft());
  const rejected = expect(pending).rejects.toThrow('后台草稿保存超时');
  jest.advanceTimersByTime(15000); await rejected;
  expect(api.releaseIdleDraftWorker()).toBe(false);
  jest.advanceTimersByTime(180000); await settle();
  expect(workers[0].terminate).not.toHaveBeenCalled();
  reply(workers[0]);
  expect(workers[0].terminate).toHaveBeenCalledTimes(1);
});

test('a pending cloud reply does not stop an independent local save reply', async () => {
  load();
  const cloud = api.saveCloudAnnotationDraftOffMainThread(draft());
  const cloudFailure = expect(cloud).rejects.toThrow('后台草稿保存超时');
  const local = api.saveLocalAnnotationDraftOffMainThread(draft());
  reply(workers[0], 1);
  await expect(local).resolves.toMatchObject({ annotationCount: 1 });
  jest.advanceTimersByTime(21000); await cloudFailure;
});

test('a storage quota error reported by the worker rejects immediately rather than waiting for a timeout', async () => {
  load();
  const pending = api.saveLocalAnnotationDraftOffMainThread(draft());
  const rejected = expect(pending).rejects.toThrow('QuotaExceededError');
  workers[0].onmessage({ data: {
    requestId: workers[0].postMessage.mock.calls[0][0].requestId, ok: false, error: 'QuotaExceededError',
  } });
  await rejected;
  expect(api.releaseIdleDraftWorker()).toBe(true);
});
