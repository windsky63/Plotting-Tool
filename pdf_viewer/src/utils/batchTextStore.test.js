import { BatchTextStore } from './batchTextStore';
import service from '../services/multiPageBatchService';
import ocrService from '../services/ocrService';

const makeStore = options => {
  const disk = new Map();
  return new BatchTextStore({
    write: async (key, value) => disk.set(key, JSON.parse(JSON.stringify(value))),
    read: async key => disk.get(key)
  }, options);
};
const save = async (store, page, data) => {
  store.setPageData(page, data);
  await store.pendingWrites.get(String(page));
};

afterEach(() => { jest.restoreAllMocks(); service.reset(); });

test('long batches keep bounded full results and complete summaries, and read without growing memory', async () => {
  const store = makeStore({ maxPages: 2, maxBytes: 4096 });
  for (let page = 1; page <= 30; page++) {
    await save(store, page, { detections: [{ text: `page-${page}`, box: [1, 2, 3, 4] }], pipelineNumber: `P-${page}` });
  }
  expect(Object.keys(store.dataStore).length).toBeLessThanOrEqual(2);
  expect(Object.keys(store.lightDataStore)).toHaveLength(30);
  expect(store.lightDataStore[1]).toMatchObject({ detectionCount: 1, pipelineNumber: 'P-1' });
  expect(store.lightDataStore[1].detections).toBeUndefined();
  for (let page = 1; page <= 30; page++) {
    expect((await store.readFullPage(page)).detections[0].text).toBe(`page-${page}`);
  }
  expect(Object.keys(store.dataStore).length).toBeLessThanOrEqual(2);
});

test('a single oversized page is archived; failed writes retain the only full copy', async () => {
  const store = makeStore({ maxBytes: 100 });
  await save(store, 1, { detections: [{ text: 'x'.repeat(1000) }] });
  expect(store.hasPage(1)).toBe(false);
  expect((await store.readFullPage(1)).detections[0].text).toHaveLength(1000);
  const failed = new BatchTextStore({ write: async () => { throw new Error('quota'); } }, { maxBytes: 100 });
  await save(failed, 1, { detections: ['keep'] });
  expect((await failed.readFullPage(1)).detections).toEqual(['keep']);
  expect(failed.lastDiskError).toBe('quota');
});

test('batch layout receives archived OCR coordinates and preserves later metadata edits', async () => {
  const original = service.textStores.ocr;
  service.textStores.ocr = makeStore({ maxPages: 0 });
  try {
    service.storeTextResult(1, { detections: [{ text: 'filter-box', box: [1, 2] }], pipelineNumber: 'old' });
    await service.textStores.ocr.pendingWrites.get('1');
    service.pageTextDetections[1] = { ...service.pageTextDetections[1], pipelineNumber: 'corrected' };
    service.allWelds = [{ pageNum: 1 }];
    const convert = jest.spyOn(service, 'convertWeldsToAnnotations').mockImplementation((scale, rule, strategy, arrows, context) => {
      expect(context.pageTextDetections[1]).toMatchObject({ pipelineNumber: 'corrected', detections: [{ text: 'filter-box', box: [1, 2] }] });
      return [{ page: 1 }];
    });
    expect(await service.convertWeldsToAnnotationsFromCache(1)).toEqual([{ page: 1 }]);
    expect(convert).toHaveBeenCalledTimes(1);
  } finally { service.textStores.ocr = original; }
});

test('reset during OCR rejects the old task without writing into the next document', async () => {
  service.reset();
  ocrService.port = 8866;
  let complete;
  jest.spyOn(ocrService, 'detectTextOnly').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  const pending = service.detectTextFromPages('old.pdf', 1, 2);
  service.reset();
  complete({ detections: [{ text: 'old document' }], page_info: {} });
  await expect(pending).rejects.toThrow('批量任务已取消或文档已切换');
  expect(service.pageTextDetections).toEqual({});
  expect(service.pageWelds).toEqual({});
  expect(service.vectorPdfDocument).toBeNull();
});
