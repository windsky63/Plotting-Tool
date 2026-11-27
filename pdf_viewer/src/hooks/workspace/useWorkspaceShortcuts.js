import { useCallback, useEffect, useRef } from "react";
import { message } from "antd";
import { getAnnotationOrigin } from "../../utils/annotationQuality";

// Manage keyboard shortcuts and the annotation clipboard.
export default function useWorkspaceShortcuts({
  documentState,
  draftPersistence,
  setWeldStats,
  undoRedoSystem,
  logAuditEvent,
  selection,
  actions,
  annotationTools,
}) {
  const {
    annotationEditHandlerRef,
    selectedAnnotation,
    annotations,
    selectedAnnotationIds,
    lastSelectedAnnotationIdRef,
    annotationsRef,
    pdfPointerPositionRef,
    setAnnotations,
    setSelectedAnnotation,
    setSelectedAnnotationIds,
  } = selection;
  const {
    handleUndo,
    handleRedo,
    handlePrint,
    handleOpenPDFClick,
    handleQuickSave,
    handleToggleAnnotationMode,
    handleTogglePipeSegmentMode,
    handlePageChange,
    handleScaleChange,
  } = actions;
  const {
    annotationMode,
    annotationBorderShape,
    setAnnotationBorderShape,
    setRulesVisible,
    rulesVisible,
    pipeSegmentMode,
  } = annotationTools;
  const {
    currentPage,
    totalPages,
    scale,
    pdfFilePath,
  } = documentState;
  const {
    markAnnotationDraftDirty,
  } = draftPersistence;
  const handleEditCurrentAnnotationShortcut = useCallback(() => {
    if (!annotationEditHandlerRef.current) {
      message.warning('标注编辑功能尚未就绪');
      return;
    }

    const selected = selectedAnnotation
      ? annotations.find(ann => ann.id === selectedAnnotation)
      : null;

    const latestOnCurrentPage = [...annotations]
      .reverse()
      .find(ann => ann.page === currentPage && ann.remark !== '管段号');

    const targetAnnotation = selected || latestOnCurrentPage;

    if (!targetAnnotation) {
      message.info('当前页没有可编辑的焊口标注');
      return;
    }

    annotationEditHandlerRef.current(targetAnnotation);
  }, [annotations, currentPage, selectedAnnotation]);

  const handleCopySelectedAnnotation = useCallback(() => {
    const selectionIds = selectedAnnotationIds.length > 0
      ? selectedAnnotationIds
      : [selectedAnnotation || lastSelectedAnnotationIdRef.current].filter(Boolean);
    const uniqueSelectionIds = Array.from(new Set(selectionIds));
    const selectedIdSet = new Set(uniqueSelectionIds);
    const targetAnnotations = annotationsRef.current.filter(annotation => selectedIdSet.has(annotation.id));
    const weldAnnotations = targetAnnotations.filter(annotation => annotation.remark !== '管段号');

    if (weldAnnotations.length === 0) {
      message.info('请先选中一个焊口标注');
      return;
    }

    const primaryId = selectedAnnotation && weldAnnotations.some(annotation => annotation.id === selectedAnnotation)
      ? selectedAnnotation
      : weldAnnotations[0].id;
    const primaryAnnotation = weldAnnotations.find(annotation => annotation.id === primaryId) || weldAnnotations[0];

    copiedAnnotationRef.current = {
      annotations: weldAnnotations.map(annotation => ({ ...annotation })),
      anchor: {
        x: primaryAnnotation.endX ?? primaryAnnotation.startX ?? 0,
        y: primaryAnnotation.endY ?? primaryAnnotation.startY ?? 0
      }
    };
    message.success(`已复制 ${weldAnnotations.length} 个焊口`);
  }, [selectedAnnotation, selectedAnnotationIds]);

  const handlePasteCopiedAnnotation = useCallback(() => {
    const copiedPayload = copiedAnnotationRef.current;
    if (!copiedPayload?.annotations?.length) {
      message.info('请先选中焊口并按 Ctrl+C 复制');
      return;
    }

    const pastePosition = pdfPointerPositionRef.current;
    if (!pastePosition) {
      message.info('请先把鼠标移动到 PDF 页面上的粘贴位置');
      return;
    }

    markAnnotationDraftDirty();
    const pasteDeltaX = pastePosition.x - copiedPayload.anchor.x;
    const pasteDeltaY = pastePosition.y - copiedPayload.anchor.y;
    const latestAutoBatchAnnotation = [...annotationsRef.current]
      .reverse()
      .find(item => item?.isBatchGenerated && getAnnotationOrigin(item) === 'auto' && item.batchRunId);
    const pastedAnnotations = copiedPayload.annotations.map((copiedAnnotation, index) => ({
      ...copiedAnnotation,
      id: `${Date.now()}_${index}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: new Date().toISOString(),
      page: pastePosition.page,
      startX: (copiedAnnotation.startX ?? 0) + pasteDeltaX,
      startY: (copiedAnnotation.startY ?? 0) + pasteDeltaY,
      endX: (copiedAnnotation.endX ?? copiedAnnotation.startX ?? 0) + pasteDeltaX,
      endY: (copiedAnnotation.endY ?? copiedAnnotation.startY ?? 0) + pasteDeltaY,
      isUploaded: false,
      origin: 'manual',
      batchRunId: latestAutoBatchAnnotation?.batchRunId || null,
      qualityCorrection: !!latestAutoBatchAnnotation?.batchRunId,
      qualityModified: false,
      isBatchGenerated: false
    }));
    const pastedIds = pastedAnnotations.map(annotation => annotation.id);

    const pasteCommand = {
      description: `粘贴焊口 (${pastedAnnotations.length}个)`,
      execute: () => {
        setAnnotations(prev => [...prev, ...pastedAnnotations]);
        setSelectedAnnotation(pastedIds[pastedIds.length - 1]);
        setSelectedAnnotationIds(pastedIds);
        lastSelectedAnnotationIdRef.current = pastedIds[pastedIds.length - 1];
        setWeldStats(prev => ({
          ...prev,
          manuallyAdded: prev.manuallyAdded + pastedAnnotations.length
        }));
      },
      undo: () => {
        const pastedIdSet = new Set(pastedIds);
        setAnnotations(prev => prev.filter(annotation => !pastedIdSet.has(annotation.id)));
        setWeldStats(prev => ({
          ...prev,
          manuallyAdded: Math.max(0, prev.manuallyAdded - pastedAnnotations.length)
        }));
        if (pastedIdSet.has(lastSelectedAnnotationIdRef.current)) {
          lastSelectedAnnotationIdRef.current = null;
        }
        setSelectedAnnotation(prev => (pastedIdSet.has(prev) ? null : prev));
        setSelectedAnnotationIds(prev => prev.filter(id => !pastedIdSet.has(id)));
      }
    };

    undoRedoSystem.executeCommand(pasteCommand);
    logAuditEvent('weld_add_manual', {
      count: pastedAnnotations.length,
      page: pastePosition.page || currentPage,
      pages: [pastePosition.page || currentPage],
      manualPages: 1,
      source: 'paste',
      batchRunIds: [latestAutoBatchAnnotation?.batchRunId].filter(Boolean)
    });
    message.success(`已粘贴 ${pastedAnnotations.length} 个焊口`);
  }, [undoRedoSystem, logAuditEvent, currentPage]);

  // 键盘快捷键处理
  useEffect(() => {
    const handleKeyDown = (event) => {
      // 检查是否在输入框中，如果是则不处理快捷键
      const activeElement = document.activeElement;
      const isInputElement = activeElement && (
        activeElement.tagName === 'INPUT' || 
        activeElement.tagName === 'TEXTAREA' || 
        activeElement.contentEditable === 'true'
      );

      if (isInputElement) {
        return;
      }

      // 处理快捷键，忽略大小写
      // 使用 event.key.toLowerCase() 和 event.code 双重判断，确保在所有情况下都不区分大小写
      const key = event.key.toLowerCase();
      const code = event.code; // 物理按键代码，不受大小写影响

      // Ctrl+Z: 撤销
      if (event.ctrlKey && (key === 'z' || code === 'KeyZ') && !event.shiftKey) {
        event.preventDefault();
        if (undoRedoSystem.canUndo) {
          handleUndo();
        }
        return;
      }

      // Ctrl+Y 或 Ctrl+Shift+Z: 重做
      if ((event.ctrlKey && (key === 'y' || code === 'KeyY')) || (event.ctrlKey && event.shiftKey && (key === 'z' || code === 'KeyZ'))) {
        event.preventDefault();
        if (undoRedoSystem.canRedo) {
          handleRedo();
        }
        return;
      }

      // Ctrl+C: 复制选中的焊口标注
      if (event.ctrlKey && (key === 'c' || code === 'KeyC')) {
        event.preventDefault();
        handleCopySelectedAnnotation();
        return;
      }

      // Ctrl+V: 粘贴复制的焊口标注到鼠标所在PDF位置
      if (event.ctrlKey && (key === 'v' || code === 'KeyV')) {
        event.preventDefault();
        handlePasteCopiedAnnotation();
        return;
      }

      // Ctrl+P: 打印
      if (event.ctrlKey && (key === 'p' || code === 'KeyP')) {
        event.preventDefault();
        handlePrint();
        return;
      }

      // Ctrl+O: 打开文件
      if (event.ctrlKey && (key === 'o' || code === 'KeyO')) {
        event.preventDefault();
        handleOpenPDFClick();
        return;
      }
      
      // Ctrl+S: 保存到原文件
      if (event.ctrlKey && (key === 's' || code === 'KeyS')) {
        event.preventDefault();
        handleQuickSave();
        return;
      }

      // F: 搜索
      if ((key === 'f' || code === 'KeyF') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        // 聚焦到搜索框
        const searchInput = document.querySelector('.ant-input-search input');
        if (searchInput) {
          searchInput.focus();
        }
        return;
      }

      // A: 切换标注模式
      if ((key === 'a' || code === 'KeyA') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        handleToggleAnnotationMode();
        return;
      }

      // E: 标注模式下编辑当前页最近的焊口标注
      if ((key === 'e' || code === 'KeyE') && !event.ctrlKey && !event.altKey && !event.shiftKey && annotationMode) {
        event.preventDefault();
        handleEditCurrentAnnotationShortcut();
        return;
      }

      // Q: 在菱形框与圆形框之间切换
      if ((key === 'q' || code === 'KeyQ') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        const qShapeCycle = ['diamond', 'circle'];
        const currentShapeIndex = qShapeCycle.indexOf(annotationBorderShape);
        const newShape = qShapeCycle[(currentShapeIndex + 1) % qShapeCycle.length];
        setAnnotationBorderShape(newShape);
        return;
      }

      // W: 切换现场焊缝与车间焊缝
      if ((key === 'w' || code === 'KeyW') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        const newShape = annotationBorderShape === 'field-weld' ? 'shop-weld' : 'field-weld';
        setAnnotationBorderShape(newShape);
        return;
      }

      // D: 切换管段号模式
      if ((key === 'd' || code === 'KeyD') && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        handleTogglePipeSegmentMode();
        return;
      }

      // 空格键: 切换标注管理栏显示/隐藏
      if (event.key === ' ' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        setRulesVisible(visible => !visible);
        return;
      }

      // 其他快捷键的正常处理
      // 检查是否是按钮或其他可聚焦的UI元素
      const isUIElement = activeElement && (
        activeElement.tagName === 'BUTTON' ||
        activeElement.classList.contains('ant-btn') ||
        activeElement.classList.contains('ant-select') ||
        activeElement.classList.contains('ant-input-number') ||
        activeElement.closest('.ant-btn') ||
        activeElement.closest('.ant-select') ||
        activeElement.closest('.ant-input-number')
      );
      
      // 如果当前焦点在UI元素上，移除焦点并继续处理快捷键
      if (isUIElement) {
        activeElement.blur(); // 移除按钮焦点
        // 将焦点转移到document.body上，确保快捷键能正常工作
        document.body.focus();
      }

      // 左右箭头键: 翻页
      if (event.key === 'ArrowLeft' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (currentPage > 1) {
          handlePageChange(currentPage - 1);
        }
        return;
      }

      if (event.key === 'ArrowRight' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (currentPage < totalPages) {
          handlePageChange(currentPage + 1);
        }
        return;
      }

      // +/-: 缩放
      if (event.key === '=' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        handleScaleChange(Math.min(3.0, scale + 0.25));
        return;
      }

      if (event.key === '-' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        handleScaleChange(Math.max(0.25, scale - 0.25));
        return;
      }

      // R键已用于标注框选择（车间焊缝），不再用于切换规则面板
    };

    document.addEventListener('keydown', handleKeyDown);
    
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    undoRedoSystem.canUndo, 
    undoRedoSystem.canRedo, 
    currentPage, 
    totalPages, 
    scale, 
    rulesVisible,
    annotationMode,
    pipeSegmentMode,
    annotationBorderShape,
    pdfFilePath,
    annotations,
    handleEditCurrentAnnotationShortcut,
    handleCopySelectedAnnotation,
    handlePasteCopiedAnnotation
  ]);


  const copiedAnnotationRef = useRef(null);

  return {
    handleCopySelectedAnnotation,
    handlePasteCopiedAnnotation,
  };
}
