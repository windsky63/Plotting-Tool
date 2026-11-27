import { readWorkspaceAppAst } from '../testUtils/workspaceAppSource';



import generate from '@babel/generator';

const ast = readWorkspaceAppAst();
const app = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'AppContent');
const declarations = app.body.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : []);
const callback = (name, context) => {
  let declaration = declarations.find(node => node.id.name === name);
  const visit = node => {
    if (!node || typeof node !== 'object' || declaration) return;
    if (node.type === 'VariableDeclarator' && node.id.name === name) declaration = node;
    else Object.values(node).forEach(value => Array.isArray(value) ? value.forEach(visit) : visit(value));
  };
  if (!declaration) visit(app);
  const handler = declaration.init.type === 'CallExpression' ? declaration.init.arguments[0] : declaration.init;
  return new Function(...Object.keys(context), `return (${generate(handler).code});`)(...Object.values(context));
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const makeFile = (name, read) => {
  const file = new File(['pdf'], name);
  file.arrayBuffer = jest.fn(read || (async () => new Uint8Array([name.charCodeAt(0)]).buffer));
  return file;
};
const options = { skipPdfMetadata: true, skipCloudDraftPrompt: true };

function openContext() {
  const context = {
    pdfOpenRequestRef: { current: 0 }, cloudAnnotationDraftGenerationRef: { current: 0 },
    undoRedoSystem: { clearHistory: jest.fn() }, isElectron: () => false,
    cancelPdfMetadataRead: jest.fn(), releaseIdleDraftWorker: jest.fn(),
    loadLatestAnnotationDraft: jest.fn(async () => null),
    resetAnnotationDraftState: jest.fn(() => { context.cloudAnnotationDraftGenerationRef.current++; }),
    pdfDraftSummaryRef: { current: null }, currentPdfDraftInfoRef: { current: null }, cloudRecoveryPrefetchRef: { current: null },
    MAX_RESIDENT_PDF_BUFFER_BYTES: 64 * 1024 * 1024,
    warnIfPdfEncrypted: jest.fn(async () => {}),
    buildPdfDraftFileInfo: jest.fn(async file => ({ fingerprint: file.name })),
    getAnnotationDraftUserKey: () => 'test', getCurrentProjectDraftFileInfo: info => info,
    performanceRef: { current: {} },
  };
  for (const name of ['setAnnotations', 'setBatchSequenceDraftState', 'setTotalPages', 'setPdfArrayBuffer', 'setPdfFilePath',
    'setPdfFile', 'setPdfFileName', 'setCurrentPage', 'setSearchText', 'setSearchResults', 'setCurrentSearchIndex', 'setPageRecognitionData']) {
    context[name] = jest.fn();
  }
  return context;
}

test.each(['success', 'failure'])('an older PDF read finishing with %s cannot overwrite the latest document', async outcome => {
  const slow = deferred();
  const context = openContext();
  const open = callback('handleFileSelect', context);
  const firstFile = makeFile('A.pdf', () => slow.promise);
  const first = open(firstFile, options);
  await Promise.resolve();
  expect(firstFile.arrayBuffer).toHaveBeenCalled();
  await open(makeFile('B.pdf'), options);
  const previousBufferWrites = context.setPdfArrayBuffer.mock.calls.length;
  if (outcome === 'success') slow.resolve(new Uint8Array([65]).buffer);
  else slow.reject(new Error('old file unavailable'));
  await first;
  expect(context.setPdfFile).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'B.pdf' }));
  expect(context.setPdfArrayBuffer).toHaveBeenCalledTimes(previousBufferWrites);
  expect(new Uint8Array(context.setPdfArrayBuffer.mock.calls.at(-1)[0])[0]).toBe(66);
  expect(context.currentPdfDraftInfoRef.current.fingerprint).toBe('B.pdf');
});

test('a stale draft lookup cannot reset the newer document before file reading starts', async () => {
  const slow = deferred();
  const context = openContext();
  context.loadLatestAnnotationDraft.mockImplementationOnce(() => slow.promise);
  const open = callback('handleFileSelect', context);
  const firstFile = makeFile('A.pdf');
  const first = open(firstFile, options);
  await open(makeFile('B.pdf'), options);
  slow.resolve(null);
  await first;
  expect(firstFile.arrayBuffer).not.toHaveBeenCalled();
  expect(context.resetAnnotationDraftState).toHaveBeenCalledTimes(1);
  expect(context.setPdfFile).toHaveBeenCalledTimes(1);
  expect(context.currentPdfDraftInfoRef.current.fingerprint).toBe('B.pdf');
});

test('switching documents clears the previous buffer immediately and guards encryption-check completion', async () => {
  const slow = deferred();
  const context = openContext();
  context.warnIfPdfEncrypted.mockImplementationOnce(() => slow.promise);
  const open = callback('handleFileSelect', context);
  const first = open(makeFile('A.pdf'), options);
  await Promise.resolve(); await Promise.resolve();
  expect(context.setPdfArrayBuffer).toHaveBeenLastCalledWith(null);
  await open(makeFile('B.pdf'), options);
  const writes = context.setPdfArrayBuffer.mock.calls.length;
  slow.resolve();
  await first;
  expect(context.setPdfArrayBuffer).toHaveBeenCalledTimes(writes);
  expect(context.setPdfFilePath).toHaveBeenLastCalledWith(null);
});

test.each([false, true])('redo keeps the original current-page targets after navigation (keepBox=%s)', keepBox => {
  const original = [{ id: 'a', page: 1, type: 'text', text: 'A' }, { id: 'b', page: 2, type: 'text', text: 'B' }];
  let state = original, command;
  const context = {
    annotations: original, currentPageRef: { current: 1 }, annotationRules: [], activeAnnotationRule: null,
    markAnnotationDraftDirty: jest.fn(), discardLatestAnnotationDraft: jest.fn(),
    setAnnotations: update => { state = typeof update === 'function' ? update(state) : update; },
    setNewlyAddedAnnotations: jest.fn(), setAnnotationRules: jest.fn(), setActiveAnnotationRule: jest.fn(), setWeldStats: jest.fn(),
    message: { warning: jest.fn() }, logAuditEvent: jest.fn(), buildOriginCounts: () => ({}), getAnnotationOrigin: () => 'manual',
    undoRedoSystem: { executeCommand: next => { command = next; next.execute(); } }
  };
  callback('handleClearAllAnnotations', context)({ scope: 'current', keepBox });
  const firstResult = state;
  command.undo();
  expect(state).toEqual(original);
  context.currentPageRef.current = 2;
  command.execute();
  expect(state).toEqual(firstResult);
  expect(state.find(item => item.id === 'b')).toEqual(original[1]);
});

test('Electron open results from a superseded request cannot replace the latest path or buffer', async () => {
  const context = {
    isElectron: () => true,
    fileAdapter: { openPDF: jest.fn(async () => ({ file: 'A.pdf', filePath: 'A.pdf', arrayBuffer: new Uint8Array([65]) })) },
    requestH3ProjectSelection: jest.fn(async () => ({ value: 'project' })),
    pdfOpenRequestRef: { current: 2 }, handleFileSelect: jest.fn(async () => 1),
    setPdfFilePath: jest.fn(), setPdfArrayBuffer: jest.fn(), setPdfFileName: jest.fn(), message: { error: jest.fn() }
  };
  await callback('handleOpenPDFClick', context)();
  expect(context.setPdfFilePath).not.toHaveBeenCalled();
  expect(context.setPdfArrayBuffer).not.toHaveBeenCalled();
});

test.each(['path', 'blob'])('Electron %s events also reject late reads from a superseded document', async format => {
  const slow = deferred();
  const context = openContext();
  context.loadAnnotationsFromPDFMetadata = jest.fn(async () => null);
  context.fetch = jest.fn(async url => ({ arrayBuffer: () => url.includes('A')
    ? slow.promise : Promise.resolve(new Uint8Array([66]).buffer) }));
  const open = callback('processPDFData', context);
  const data = name => format === 'path' ? `${name}.pdf` : { url: `blob:${name}`, fileName: `${name}.pdf`, filePath: `${name}.pdf` };
  const first = open(data('A'));
  await Promise.resolve();
  await open(data('B'));
  const writes = context.setPdfArrayBuffer.mock.calls.length;
  slow.resolve(new Uint8Array([65]).buffer);
  await first;
  expect(context.setPdfArrayBuffer).toHaveBeenCalledTimes(writes);
  expect(new Uint8Array(context.setPdfArrayBuffer.mock.calls.at(-1)[0])[0]).toBe(66);
  expect(context.loadAnnotationsFromPDFMetadata).toHaveBeenCalledTimes(1);
});
