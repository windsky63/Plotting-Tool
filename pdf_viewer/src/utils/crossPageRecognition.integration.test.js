import fs from 'fs';
import path from 'path';
import { parse } from '@babel/parser';
import generate from '@babel/generator';
import { PageDataCache } from './pageDataCache';
import { buildScaffoldMaterialLibrary, cleanScaffoldText, isScaffoldDetection } from './scaffoldRecognitionUtils';

function callback(file, name, context) {
  const ast = parse(fs.readFileSync(path.join(__dirname, file), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  let found;
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id.name === name) found = node.init.arguments[0];
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast.program);
  return new Function(...Object.keys(context), `return (${generate(found).code});`)(...Object.values(context));
}

async function makeCache(evict = false) {
  const disk = new Map();
  const cache = new PageDataCache(0, {
    write: async (key, value) => disk.set(key, JSON.parse(JSON.stringify(value))),
    read: async key => disk.get(key)
  });
  for (const page of [1, 2]) {
    cache.setPageData(page, { drawingNumber: 'DWG-1', pageNumber: String(page),
      detections: [{ text: `S-00000${page}`, box: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2], [0.1, 0.2]] }] });
    cache.setPageStatus(page, 'completed');
  }
  await Promise.all([...cache.pendingWrites.values()]);
  // readFullPage never depends on the visible page.
  if (evict) cache.cleanup(100);
  else for (const page of [1, 2]) cache.dataStore[page] = await cache.readFullPage(page);
  return cache;
}

function scaffoldContext(cache) {
  const commits = [];
  return { commits, pageCache: cache, globalScaffoldTaskRef: { current: null }, markAnnotationDraftDirty: jest.fn(),
    materialBindingRows: [], buildScaffoldMaterialLibrary, cleanScaffoldText, isScaffoldDetection,
    pageSize: { width: 1190, height: 841 }, scale: 1, annotationFontSize: 34, annotationFrameSize: 56.7,
    scaleAnnotationValue: value => value, createAnnotationCommand: (label, execute, undo) => ({ execute, undo }),
    setAnnotations: update => commits.push(update([])),
    undoRedoSystem: { executeCommand: command => command.execute() },
    message: { warning: jest.fn(), error: jest.fn(), success: jest.fn() }
  };
}

test('actual global scaffold handler produces the same annotations from memory and archived OCR', async () => {
  const resident = scaffoldContext(await makeCache(false));
  const archived = scaffoldContext(await makeCache(true));
  for (const context of [resident, archived]) {
    await callback('../hooks/workspace/useScaffoldAnnotations.js', 'handleBatchAddAllScaffoldAnnotations', context)();
    expect(context.message.error).not.toHaveBeenCalled();
    expect(context.commits).toHaveLength(1);
    expect(context.commits[0]).toHaveLength(2);
  }
  expect(archived.commits[0]).toEqual(resident.commits[0]);
  expect(archived.pageCache.hasPage(1)).toBe(false);
});

test('a failed read or a document switch prevents partial scaffold commits', async () => {
  for (const switchDocument of [false, true]) {
    const cache = await makeCache(true);
    const read = cache.storage.read;
    let calls = 0;
    cache.storage.read = async key => {
      if (++calls === 2) {
        if (switchDocument) cache.reset();
        else throw new Error('disk unavailable');
      }
      return read(key);
    };
    const context = scaffoldContext(cache);
    await callback('../hooks/workspace/useScaffoldAnnotations.js', 'handleBatchAddAllScaffoldAnnotations', context)();
    expect(context.commits).toHaveLength(0);
    expect(context.message.error).toHaveBeenCalledTimes(1);
  }
});

test('actual cross-page selected-box handler reads archived coordinates before committing', async () => {
  const cache = await makeCache(true);
  const context = { recognitionCache: cache, globalHighlightedTaskRef: { current: null },
    ocrState: { selectedDetectionIndices: { 1: new Set([0]), 2: new Set([0]) } },
    onBatchAddScaffoldAnnotations: jest.fn(), setOcrState: jest.fn(),
    getPageRecognitionData: page => cache.getPageData(page),
    message: { error: jest.fn(), success: jest.fn(), info: jest.fn() }
  };
  await callback('../components/PDFViewer.js', 'handleGlobalHighlightedAnnotations', context)();
  expect(context.message.error).not.toHaveBeenCalled();
  expect(context.onBatchAddScaffoldAnnotations).toHaveBeenCalledWith([
    expect.objectContaining({ page: 1, info: expect.objectContaining({ text: 'V1', originalText: 'S-000001' }) }),
    expect.objectContaining({ page: 2, info: expect.objectContaining({ text: 'V2', originalText: 'S-000002' }) })
  ], 'global');
  expect(cache.hasPage(1)).toBe(false);
});
