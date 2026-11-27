import { useState, useRef, useCallback, useEffect } from "react";
import { fileAdapter } from "../../adapters/fileAdapter";
import { isElectron } from "../../utils/platformDetect";
import { message } from "antd";

const DRAG_REPLACE_HINT_TIMEOUT = 3000;

// Own drag hints and timers while the caller supplies the document-open flow.
export default function usePdfFileDrop({
  requestH3ProjectSelection,
  handleFileSelect,
  pdfFile,
}) {
  const [dragHintMode, setDragHintMode] = useState(null); // null | welcome | replace
  
  const dragStateRef = useRef({ active: false, muted: false, timer: null });
  
  const clearDragHintTimer = useCallback(() => {
    if (dragStateRef.current.timer) {
      clearTimeout(dragStateRef.current.timer);
      dragStateRef.current.timer = null;
    }
  }, []);

  const resetDragState = useCallback((resetMute = true) => {
    clearDragHintTimer();
    dragStateRef.current.active = false;
    setDragHintMode(null);

    if (resetMute) {
      dragStateRef.current.muted = false;
    }
  }, [clearDragHintTimer]);

  const isFileDragEvent = useCallback((event) => {
    const types = event?.dataTransfer?.types;
    return Array.from(types || []).includes('Files');
  }, []);

  const startDragHint = useCallback((mode) => {
    const isReplaceMode = mode === 'replace';

    dragStateRef.current.active = true;

    if (isReplaceMode && dragStateRef.current.muted) {
      setDragHintMode(null);
      return;
    }

    setDragHintMode(mode);
    clearDragHintTimer();

    if (isReplaceMode) {
      dragStateRef.current.timer = setTimeout(() => {
        dragStateRef.current.timer = null;
        dragStateRef.current.muted = true;
        setDragHintMode(null);
      }, DRAG_REPLACE_HINT_TIMEOUT);
    }
  }, [clearDragHintTimer]);

  useEffect(() => {
    return () => {
      clearDragHintTimer();
    };
  }, [clearDragHintTimer]);

  // 拖拽打开PDF功能
  const handleDragOver = useCallback((e) => {
    if (!isFileDragEvent(e)) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    // 设置拖拽效果为复制
    e.dataTransfer.dropEffect = 'copy';
  }, [isFileDragEvent]);

  const handleDrop = useCallback(async (e) => {
    if (!isFileDragEvent(e)) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    resetDragState();

    try {
      // 拖拽文件必须在 drop 事件同步上下文中优先读取；弹窗等待后 DataTransfer 会失效。
      const result = await fileAdapter.handleFileDrop(e);
      const project = await requestH3ProjectSelection();
      if (!project) {
        return;
      }

      console.log('📁 拖拽打开PDF文件:', result.fileName);
      console.log('📍 文件路径:', result.filePath);
      console.log('🌐 运行环境:', isElectron() ? 'Electron' : 'Web');

      // 处理文件
      await handleFileSelect(result.file);

      // Web 环境提示
      if (!isElectron()) {
        console.log('💡 Web环境：文件将在浏览器中处理，不会保存到本地');
      }
    } catch (error) {
      console.error('❌ 拖拽文件处理失败:', error);
      message.error(error.message || '拖拽文件处理失败');
    }
  }, [handleFileSelect, isFileDragEvent, requestH3ProjectSelection, resetDragState]);

  const handleDragEnter = useCallback((e) => {
    if (!isFileDragEvent(e)) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    if (dragStateRef.current.active) {
      return;
    }

    startDragHint(pdfFile ? 'replace' : 'welcome');
  }, [isFileDragEvent, pdfFile, startDragHint]);

  const handleDragLeave = useCallback((e) => {
    if (!dragStateRef.current.active) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const leftWindow =
      e.clientX <= 0 ||
      e.clientY <= 0 ||
      e.clientX >= window.innerWidth ||
      e.clientY >= window.innerHeight;

    if (leftWindow) {
      resetDragState();
    }
  }, [resetDragState]);

  return {
    dragHintMode,
    handleDragOver,
    handleDrop,
    handleDragEnter,
    handleDragLeave,
  };
}
