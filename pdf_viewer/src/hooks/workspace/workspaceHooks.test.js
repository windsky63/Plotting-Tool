import React, { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import useAnnotationEditing from './useAnnotationEditing';
import useAnnotationDraftPersistence from './useAnnotationDraftPersistence';
import useEditablePdfTools from './useEditablePdfTools';
import usePdfFileDrop from './usePdfFileDrop';
import usePdfDocumentState from './usePdfDocumentState';
import useWorkspaceShortcuts from './useWorkspaceShortcuts';
import { useUndoRedo } from '../useUndoRedo';
import { createPageAnnotationIndex } from '../../utils/pageAnnotationIndex';

jest.mock('antd', () => ({ message: { success: jest.fn(), info: jest.fn(), warning: jest.fn(), error: jest.fn() } }));

let root, result;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('annotation edits retain their state and undo history across renders', () => {
  const dirty = jest.fn();
  function Harness({ page }) {
    const [annotations, setAnnotations] = useState([]);
    const [stats, setWeldStats] = useState({ manuallyAdded: 0 });
    const history = useUndoRedo();
    const annotationsRef = useRef(annotations);
    annotationsRef.current = annotations;
    const indexRef = useRef(null);
    indexRef.current = createPageAnnotationIndex(annotations);
    const latestAutoBatchAnnotationRef = useRef(null);
    const editing = useAnnotationEditing({
      annotations, setAnnotations, setWeldStats, undoRedoSystem: history,
      createAnnotationCommand: (description, execute, undo) => ({ description, execute, undo }),
      annotationMode: true, latestAutoBatchAnnotationRef, annotationColor: '#f00',
      annotationFrameSize: 56.7, markAnnotationDraftDirty: dirty, logAuditEvent: jest.fn(),
      currentPage: page, annotationPageIndexRef: indexRef, annotationsRef,
      updateRuleCurrentNumber: jest.fn(), discardLatestAnnotationDraft: jest.fn(),
      annotationRules: [], activeAnnotationRule: null,
      setAnnotationRules: jest.fn(), setActiveAnnotationRule: jest.fn(), areaDeleteType: 'all',
    });
    result = { ...editing, annotations, history, stats };
    return null;
  }
  act(() => root.render(<Harness page={1} />));
  act(() => result.handleAnnotationAdd({ id: 'first', page: 1, text: 'W1' }));
  act(() => root.render(<Harness page={2} />));
  act(() => result.handleAnnotationAdd({ id: 'second', page: 2, text: 'W2' }));
  expect(result.annotations.map(item => item.id)).toEqual(['first', 'second']);
  expect(result.stats.manuallyAdded).toBe(2);
  act(() => result.history.undo());
  expect(result.annotations.map(item => item.id)).toEqual(['first']);
  act(() => result.history.redo());
  expect(result.annotations.map(item => item.id)).toEqual(['first', 'second']);
  expect(dirty).toHaveBeenCalledWith(2);
});

test('draft persistence follows page changes and removes unload listeners on unmount', () => {
  const add = jest.spyOn(window, 'addEventListener');
  const remove = jest.spyOn(window, 'removeEventListener');
  const annotations = [];
  const index = createPageAnnotationIndex(annotations);
  const history = { trimHistory: jest.fn() };
  function Harness({ page }) {
    result = useAnnotationDraftPersistence({
      currentPage: page, setBatchSequenceDraftState: jest.fn(), annotationPageIndex: index,
      pdfFile: null, getCurrentProjectContext: () => ({}),
      getCurrentProjectDraftFileInfo: value => value, pdfFileName: '', annotations,
      batchSequenceDraftState: null, scale: 1, totalPages: 2, undoRedoSystem: history,
    });
    return null;
  }
  act(() => root.render(<Harness page={1} />));
  const fileInfoRef = result.currentPdfDraftInfoRef;
  act(() => root.render(<Harness page={2} />));
  expect(result.currentPdfDraftInfoRef).toBe(fileInfoRef);
  expect(result.currentPageForDraftRef.current).toBe(2);
  const listener = add.mock.calls.filter(([type]) => type === 'beforeunload').pop()[1];
  act(() => root.unmount());
  expect(remove).toHaveBeenCalledWith('beforeunload', listener);
  add.mockRestore();
  remove.mockRestore();
});

test('editable PDF dialogs own persistent state and reset it when reopened', () => {
  function Harness() { result = useEditablePdfTools(); return null; }
  act(() => root.render(<Harness />));
  act(() => result.handleMergeEditablePdfFiles({ target: { files: [{ name: 'one.pdf' }, { name: 'notes.txt' }] } }));
  expect(result.editableMergeFiles).toEqual([{ name: 'one.pdf' }]);
  act(() => result.handleMergeEditablePDF());
  expect(result.editableMergeVisible).toBe(true);
  expect(result.editableMergeFiles).toEqual([]);
  act(() => result.setEditableSplitRanges('2-4'));
  act(() => root.render(<Harness />));
  expect(result.editableSplitRanges).toBe('2-4');
  act(() => result.handleSplitEditablePDF());
  expect(result.editableSplitRanges).toBe('');
  expect(result.editableSplitVisible).toBe(true);
});

test('file replacement hint expires and its timer is released on unmount', () => {
  function Harness() {
    result = usePdfFileDrop({ pdfFile: {}, requestH3ProjectSelection: jest.fn(), handleFileSelect: jest.fn() });
    return null;
  }
  act(() => root.render(<Harness />));
  const event = { dataTransfer: { types: ['Files'] }, preventDefault: jest.fn(), stopPropagation: jest.fn() };
  act(() => result.handleDragEnter(event));
  expect(result.dragHintMode).toBe('replace');
  act(() => jest.advanceTimersByTime(3000));
  expect(result.dragHintMode).toBe(null);
  act(() => root.unmount());
  expect(jest.getTimerCount()).toBe(0);
});

test('shared document state keeps the open-request identity across page and scale changes', () => {
  function Harness() { result = usePdfDocumentState(); return null; }
  act(() => root.render(<Harness />));
  const requestRef = result.pdfOpenRequestRef;
  const file = new File(['pdf'], 'drawing.pdf');
  requestRef.current = 5;
  act(() => {
    result.setPdfFile(file);
    result.setCurrentPage(3);
    result.setScale(1.5);
  });
  act(() => root.render(<Harness />));
  expect(result.pdfFile).toBe(file);
  expect(result.currentPage).toBe(3);
  expect(result.scale).toBe(1.5);
  expect(result.pdfOpenRequestRef).toBe(requestRef);
  expect(result.pdfOpenRequestRef.current).toBe(5);
});

test('keyboard clipboard survives page changes, supports undo and ignores typing in inputs', () => {
  const dirty = jest.fn();
  const open = jest.fn();
  function Harness({ page }) {
    const [annotations, setAnnotations] = useState([
      { id: 'source', page: 1, text: 'W1', startX: 10, startY: 20, endX: 30, endY: 40 },
    ]);
    const [selectedAnnotation, setSelectedAnnotation] = useState('source');
    const [selectedAnnotationIds, setSelectedAnnotationIds] = useState(['source']);
    const annotationsRef = useRef(annotations);
    annotationsRef.current = annotations;
    const lastSelectedAnnotationIdRef = useRef('source');
    const pdfPointerPositionRef = useRef({ page: 2, x: 100, y: 200 });
    const annotationEditHandlerRef = useRef(jest.fn());
    const history = useUndoRedo();
    useWorkspaceShortcuts({
      documentState: { currentPage: page, totalPages: 3, scale: 1, pdfFilePath: null },
      draftPersistence: { markAnnotationDraftDirty: dirty },
      selection: {
        annotationEditHandlerRef, selectedAnnotation, annotations, selectedAnnotationIds,
        lastSelectedAnnotationIdRef, annotationsRef, pdfPointerPositionRef,
        setAnnotations, setSelectedAnnotation, setSelectedAnnotationIds,
      },
      actions: {
        handleUndo: history.undo, handleRedo: history.redo, handlePrint: jest.fn(),
        handleOpenPDFClick: open, handleQuickSave: jest.fn(),
        handleToggleAnnotationMode: jest.fn(), handleTogglePipeSegmentMode: jest.fn(),
        handlePageChange: jest.fn(), handleScaleChange: jest.fn(),
      },
      annotationTools: {
        annotationMode: true, annotationBorderShape: 'circle', setAnnotationBorderShape: jest.fn(),
        setRulesVisible: jest.fn(), rulesVisible: false, pipeSegmentMode: false,
      },
      setWeldStats: jest.fn(), undoRedoSystem: history, logAuditEvent: jest.fn(),
    });
    result = { annotations };
    return null;
  }
  const key = letter => act(() => document.dispatchEvent(new KeyboardEvent('keydown', {
    key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true,
  })));
  act(() => root.render(<Harness page={1} />));
  key('c');
  act(() => root.render(<Harness page={2} />));
  key('v');
  expect(result.annotations).toHaveLength(2);
  expect(result.annotations[1]).toMatchObject({ page: 2, startX: 80, startY: 180, endX: 100, endY: 200 });
  key('z');
  expect(result.annotations).toHaveLength(1);
  key('y');
  expect(result.annotations).toHaveLength(2);
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  key('o');
  expect(open).not.toHaveBeenCalled();
  input.remove();
  act(() => root.unmount());
  key('o');
  expect(open).not.toHaveBeenCalled();
});
