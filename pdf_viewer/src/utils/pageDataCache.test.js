import { PageDataCache } from './pageDataCache';

const makeStorage = () => {
  const disk = new Map();
  return {
    write: jest.fn(async (key, data) => disk.set(key, JSON.parse(JSON.stringify(data)))),
    read: jest.fn(async key => disk.get(key) || null)
  };
};
const settleWrites = cache => Promise.all([...cache.pendingWrites.values()]);

afterEach(() => jest.useRealTimers());

test('task reads restore evicted pages without navigating or retaining full results', async () => {
  const cache = new PageDataCache(1, makeStorage());
  cache.setPageData(1, { detections: [{ text: 'S-1', box: [1, 2] }] });
  cache.setPageData(20, { detections: [] });
  await settleWrites(cache);
  await cache.showPage(20);
  cache.cleanup(20);
  const notify = jest.fn();
  cache.subscribe(notify);
  expect((await cache.readFullPage(1)).detections[0].text).toBe('S-1');
  expect(cache.visiblePage).toBe(20);
  expect(cache.hasPage(1)).toBe(false);
  expect(notify).not.toHaveBeenCalled();
  expect(await cache.readFullPage(99)).toBeNull();
});

test('task reads reject missing cache entries and document/revision changes', async () => {
  const storage = makeStorage();
  const cache = new PageDataCache(1, storage);
  cache.setPageData(1, { detections: ['old'] });
  await settleWrites(cache);
  cache.cleanup(20);
  storage.read.mockResolvedValueOnce(null);
  await expect(cache.readFullPage(1)).rejects.toThrow('第 1 页识别缓存缺失');
  let complete;
  storage.read.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const pending = cache.readFullPage(1);
  await Promise.resolve();
  cache.setPageData(1, { detections: ['new'] });
  complete({ detections: ['old'] });
  await expect(pending).rejects.toThrow('文档或识别结果已改变');
  const scope = cache.scope;
  cache.reset();
  await expect(cache.readFullPage(1, { scope })).rejects.toThrow('文档或识别结果已改变');
});

test('evicted results restore all recognition boxes and material data without recognizing again', async () => {
  jest.useFakeTimers();
  const storage = makeStorage();
  const cache = new PageDataCache(1, storage);
  const result = { materials: [{ text: 'pipe' }], detections: [{ text: 'weld', box: [1, 2, 3, 4] }], rawLogicalRows: [['pipe']] };
  cache.setPageData(1, result);
  cache.setPageStatus(1, 'completed');
  cache.setPageData(10, { detections: [] });
  await settleWrites(cache);
  cache.cleanup(10);
  expect(cache.hasPage(1)).toBe(false);
  expect(cache.getPageData(1)._isLightData).toBe(true);
  const changed = jest.fn();
  cache.subscribe(changed);
  expect(await cache.showPage(1)).toEqual(result);
  expect(cache.getPageData(1).detections).toEqual(result.detections);
  expect(cache.getPageStatus(1)).toBe('completed');
  expect(changed).toHaveBeenCalledTimes(1);
  expect(storage.write).toHaveBeenCalledTimes(2);
});

test('failed disk writes preserve full results during emergency cleanup', async () => {
  const cache = new PageDataCache(1, { write: async () => { throw new Error('quota'); } });
  const result = { detections: [{ text: 'keep' }] };
  cache.setPageData(1, result);
  await settleWrites(cache);
  cache.emergencyCleanup(100);
  expect(cache.getPageData(1)).toBe(result);
  expect(cache.lastDiskError).toBe('quota');
});

test('a late restore cannot resurrect cleared results or a previous document', async () => {
  const storage = makeStorage();
  const cache = new PageDataCache(1, storage);
  cache.setPageData(1, { detections: ['old'] });
  await settleWrites(cache);
  cache.cleanup(10);
  let resolveRead;
  storage.read.mockImplementation(() => new Promise(resolve => { resolveRead = resolve; }));
  const pending = cache.showPage(1);
  await Promise.resolve();
  cache.setPageData(1, null);
  resolveRead({ detections: ['old'] });
  await pending;
  expect(cache.getPageData(1)).toBeNull();
  cache.reset();
  expect(await cache.showPage(1)).toBeNull();
});

test('navigation during a disk read does not retain a distant page', async () => {
  const storage = makeStorage();
  const cache = new PageDataCache(1, storage);
  cache.setPageData(1, { detections: ['old'] });
  await settleWrites(cache);
  cache.cleanup(10);
  let resolveRead;
  storage.read.mockImplementation(() => new Promise(resolve => { resolveRead = resolve; }));
  const pending = cache.showPage(1);
  await Promise.resolve();
  await cache.showPage(20);
  resolveRead({ detections: ['old'] });
  await pending;
  expect(cache.hasPage(1)).toBe(false);
});

test('background recognition cannot cancel the displayed page restore or evict it during cleanup', async () => {
  jest.useFakeTimers();
  const storage = makeStorage();
  const cache = new PageDataCache(1, storage);
  const result = { detections: [{ text: 'page 1', box: [1, 2, 3, 4] }] };
  cache.setPageData(1, result);
  await settleWrites(cache);
  cache.cleanup(20);
  expect(cache.hasPage(1)).toBe(false);

  let finishRead;
  storage.read.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
  const pending = cache.showPage(1);
  await Promise.resolve();
  // Enough background writes to exercise both write-completion cleanup and
  // the delayed cleanup scheduled every ten recognition updates.
  for (let page = 50; page < 60; page++) cache.setPageData(page, { detections: [page] });
  await settleWrites(cache);
  finishRead(result);
  expect(await pending).toEqual(result);
  jest.advanceTimersByTime(100);
  expect(cache.getPageData(1)).toEqual(result);
  cache.emergencyCleanup();
  expect(cache.getPageData(1)).toEqual(result);
  expect(cache.hasPage(59)).toBe(false);
});

test('out-of-order writes restore the latest recognition, never the older result', async () => {
  const storage = makeStorage();
  let completeOldWrite;
  const write = storage.write;
  storage.write = jest.fn((key, data) => data.detections[0] === 'old'
    ? new Promise(resolve => { completeOldWrite = async () => { await write(key, data); resolve(); }; })
    : write(key, data));
  const cache = new PageDataCache(1, storage);
  cache.setPageData(1, { detections: ['old'] });
  await Promise.resolve();
  cache.setPageData(1, { detections: ['new'] });
  await settleWrites(cache);
  await completeOldWrite();
  cache.cleanup(10);
  expect(await cache.showPage(1)).toEqual({ detections: ['new'] });
});

test('a previous-document write cannot populate the next document cache', async () => {
  let finish;
  const cache = new PageDataCache(1, { write: () => new Promise(resolve => { finish = resolve; }) });
  cache.setPageData(1, { detections: ['old document'] });
  const pending = settleWrites(cache);
  await Promise.resolve();
  cache.reset();
  finish();
  await pending;
  expect(cache.persisted.size).toBe(0);
  expect(await cache.showPage(1)).toBeNull();
});
