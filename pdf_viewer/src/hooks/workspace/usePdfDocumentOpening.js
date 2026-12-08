import { useCallback, useEffect, useRef } from "react";
import { Modal, message } from "antd";
import { cancelPdfMetadataRead, readPdfMetadata } from "../../utils/pdfMetadataReader";
import { releaseIdleDraftWorker } from "../../utils/annotationDraftPersistenceWorker";
import { normalizeTextRectangleAnnotations } from "../../utils/textRectangleFrame";
import { isElectron } from "../../utils/platformDetect";
import { draftTime, validateRecoveryDraft } from "../../utils/draftRecovery";
import { loadCloudAnnotationDraft, getAnnotationDraftUserKey } from "../../utils/annotationCloudDraftStore";
import { isSamePdfDraftFile, loadLatestAnnotationDraft, buildPdfDraftFileInfo } from "../../utils/annotationDraftStore";
import { fileAdapter } from "../../adapters/fileAdapter";

// Open PDF documents, read embedded annotations and restore matching drafts.
export default function usePdfDocumentOpening({
  documentState,
  draftPersistence,
  setSearchText,
  setSearchResults,
  setCurrentSearchIndex,
  setPageRecognitionData,
  annotationsRef,
  setAnnotations,
  setBatchSequenceDraftState,
  getCurrentProjectDraftFileInfo,
  undoRedoSystem,
  MAX_RESIDENT_PDF_BUFFER_BYTES,
  performanceRef,
  requestH3ProjectSelection,
  selectedH3ProjectRef,
}) {
  const {
    pdfOpenRequestRef,
    setPdfArrayBuffer,
    setPdfFile,
    setPdfFilePath,
    setPdfFileName,
    setCurrentPage,
    setScale,
    setTotalPages,
    pdfFile,
    totalPages,
  } = documentState;
  const {
    cloudAnnotationDraftGenerationRef,
    localAnnotationDraftFullCheckpointVersionRef,
    annotationDraftDirtyRef,
    annotationEditRevisionRef,
    draftSaveHealthRef,
    setCloudAnnotationDraftStatus,
    cloudRecoveryPrefetchRef,
    recoveryCompletionRef,
    setRecoveryDialog,
    resetAnnotationDraftState,
    pdfDraftSummaryRef,
    currentPdfDraftInfoRef,
    flushAnnotationDraft,
    startupRecoveryHandlersRef,
    startupDraftPromptShownRef,
    latestAnnotationDraftRef,
  } = draftPersistence;
  const optimizationNoticeRef = useRef(null);
  useEffect(() => () => {
    optimizationNoticeRef.current?.controller.abort();
    optimizationNoticeRef.current?.dialog?.destroy();
    optimizationNoticeRef.current = null;
  }, [pdfFile]);
  const suggestPdfOptimization = useCallback(async (hint, isCurrent) => {
    // Export optimization is currently a browser-only service. Never suggest
    // this path when it is unavailable or metadata recovery failed.
    if (!hint || isElectron() || !isCurrent()) return;
    optimizationNoticeRef.current?.controller.abort();
    optimizationNoticeRef.current?.dialog?.destroy();
    const notice = {controller: new AbortController(), dialog: null};
    optimizationNoticeRef.current = notice;
    const timer = setTimeout(() => notice.controller.abort(), 5000);
    try {
      const response = await fetch('/api/pdf-export/optimize/status', {signal: notice.controller.signal});
      if (!response.ok) return;
      const health = await response.json();
      if (!health.available || health.busy || notice.controller.signal.aborted || !isCurrent()) return;
      notice.dialog = Modal.info({
        title: '当前图纸可优化，提升加载和翻页速度',
        content: '检测到图纸中存在重复图片。您可以通过“导出PDF”选择“仅导出可编辑版”，导出后重新打开该版本，以减少文件体积并改善加载和翻页速度。',
        okText: '知道了',
        centered: true,
        maskClosable: true,
      });
    } catch { /* Optional advice must never interrupt opening a drawing. */ }
    finally { clearTimeout(timer); }
  }, []);
  const warnIfPdfEncrypted = useCallback(async (arrayBuffer, displayName = 'PDF文件') => {
    if (!arrayBuffer || !window.PDFLib?.PDFDocument) {
      return false;
    }

    try {
      const bufferCopy = arrayBuffer.slice ? arrayBuffer.slice(0) : arrayBuffer;
      await window.PDFLib.PDFDocument.load(bufferCopy, { ignoreEncryption: false });
      return false;
    } catch (error) {
      const errorText = String(error?.message || error || '');
      const isEncrypted = /encrypted|encryption|password|encrypt/i.test(errorText);
      if (!isEncrypted) {
        return false;
      }

      Modal.warning({
        title: '检测到 PDF 加密',
        content: (
          <div>
            <p>“{displayName || '当前 PDF'}”有加密或权限限制，保存和导出可能失败。</p>
            <p>请先转换为无加密 PDF。</p>
          </div>
        ),
        okText: '我知道了',
        maskClosable: false,
        keyboard: false
      });
      return true;
    }
  }, []);

  // 监听Electron的文件打开事件
  useEffect(() => {
    console.log('===== 开始设置Electron文件监听 =====');
    console.log('window.require:', typeof window.require);
    console.log('window.electronAPI:', window.electronAPI);
    
    try {
      // 共用的PDF处理函数
      const processPDFData = async (data) => {
        const openingRequest = ++pdfOpenRequestRef.current;
        const isCurrentOpening = () => openingRequest === pdfOpenRequestRef.current;
        if (typeof data === 'string') {
          // 兼容旧格式（文件路径）
          console.log('📁 收到PDF文件路径:', data);
          setPdfArrayBuffer(null);
          setPdfFile(data);
          // 读取文件内容到ArrayBuffer
          try {
            const response = await fetch(data);
            if (!isCurrentOpening()) return;
            const arrayBuffer = await response.arrayBuffer();
            if (!isCurrentOpening()) return;
            await warnIfPdfEncrypted(arrayBuffer, data.split(/[\\\/]/).pop() || 'PDF文件');
            if (!isCurrentOpening()) return;
            setPdfArrayBuffer(arrayBuffer);
            console.log('✅ 已读取PDF文件内容到内存');
          } catch (error) {
            if (!isCurrentOpening()) return;
            console.error('❌ 读取PDF文件内容失败:', error);
            setPdfArrayBuffer(null);
          }
          // 保存文件路径
          setPdfFilePath(data);
          // 从路径中提取文件名（去除扩展名）
          const fileName = data.split(/[\\\/]/).pop().replace(/\.pdf$/i, '');
          setPdfFileName(fileName);
          // 重置页面状态
          setCurrentPage(1);
          // 重置搜索状态
          setSearchText('');
          setSearchResults([]);
          setCurrentSearchIndex(-1);
          // 重置所有页面的识别状态
          setPageRecognitionData({});
          // 尝试从PDF元数据中加载标注信息
          await loadAnnotationsFromPDFMetadata(data);
        } else if (data && data.url) {
          // 新格式（Blob URL）
          console.log('📁 收到PDF文件:', data.fileName, 'URL:', data.url);
          setPdfArrayBuffer(null);
          setPdfFile(data.url);
          // 读取URL内容到ArrayBuffer
          try {
            const response = await fetch(data.url);
            if (!isCurrentOpening()) return;
            const arrayBuffer = await response.arrayBuffer();
            if (!isCurrentOpening()) return;
            await warnIfPdfEncrypted(arrayBuffer, data.fileName || 'PDF文件');
            if (!isCurrentOpening()) return;
            setPdfArrayBuffer(arrayBuffer);
            console.log('✅ 已从URL读取PDF内容到内存');
          } catch (error) {
            if (!isCurrentOpening()) return;
            console.error('❌ 读取PDF内容失败:', error);
            setPdfArrayBuffer(null);
          }
          // 保存文件名（去除扩展名）
          if (data.fileName) {
            const fileName = data.fileName.replace(/\.pdf$/i, '');
            setPdfFileName(fileName);
          }
          // 保存文件路径到全局变量，供OCR使用
          if (data.filePath) {
            window.__lastOpenedPdfPath__ = data.filePath;
            // 同时保存到React状态，供保存功能使用
            setPdfFilePath(data.filePath);
          }
          // 重置页面状态
          setCurrentPage(1);
          // 重置搜索状态
          setSearchText('');
          setSearchResults([]);
          setCurrentSearchIndex(-1);
          // 重置所有页面的识别状态
          setPageRecognitionData({});
          // 尝试从PDF元数据中加载标注信息
          await loadAnnotationsFromPDFMetadata(data.url);
        } else {
          console.error('❌ 无效的PDF数据格式:', data);
        }
      };

      // 方案1：尝试使用electronAPI（如果preload脚本工作）
      if (window.electronAPI) {

        const handleOpenPDF = async (event, data) => {
          await processPDFData(data);
        };

        const handleOpenPDFError = (event, errorMessage) => {
          console.error('❌ PDF打开失败:', errorMessage);
          // 可以显示错误消息给用户
        };

        window.electronAPI.onOpenPDF(handleOpenPDF);
        window.electronAPI.onOpenPDFError(handleOpenPDFError);
        
        return () => {
          window.electronAPI.removeOpenPDFListener(handleOpenPDF);
          window.electronAPI.removeOpenPDFErrorListener(handleOpenPDFError);
        };
      }
      
      // 方案2：直接使用require（如果启用了nodeIntegration）
      if (window.require) {
        const { ipcRenderer } = window.require('electron');
        
        const handleOpenPDF = async (event, data) => {
          await processPDFData(data);
        };

        const handleOpenPDFError = (event, errorMessage) => {
          console.error('❌ PDF打开失败:', errorMessage);
        };

        ipcRenderer.on('open-pdf', handleOpenPDF);
        ipcRenderer.on('open-pdf-error', handleOpenPDFError);
        
        return () => {
          ipcRenderer.removeListener('open-pdf', handleOpenPDF);
          ipcRenderer.removeListener('open-pdf-error', handleOpenPDFError);
        };
      }
      
      console.log('❌ 两种方案都不可用，可能在浏览器中运行');
      
    } catch (error) {
      console.error('❌ 设置Electron监听器失败:', error);
    }
  }, [warnIfPdfEncrypted]);


  // 从PDF元数据中读取标注信息
  useEffect(() => () => {cancelPdfMetadataRead(); releaseIdleDraftWorker();}, []);

  const loadAnnotationsFromPDFMetadata = useCallback(async (file) => {
    const openingRequest = pdfOpenRequestRef.current;
    const generation = cloudAnnotationDraftGenerationRef.current;
    const annotationIdsAtLoadStart = new Set(
      annotationsRef.current.map(annotation => annotation.id)
    );

    const applyLoadedAnnotations = (loadedAnnotations) => {
      if (generation !== cloudAnnotationDraftGenerationRef.current || openingRequest !== pdfOpenRequestRef.current) return;
      const normalizedLoadedAnnotations = normalizeTextRectangleAnnotations(loadedAnnotations);
      // Metadata may finish loading after a user has already started marking.
      // The next local save must therefore reconcile every page, not assume
      // the earlier page-delta draft already contains these historical marks.
      localAnnotationDraftFullCheckpointVersionRef.current += 1;
      setAnnotations(prev => {
        const addedDuringLoad = prev.filter(annotation => !annotationIdsAtLoadStart.has(annotation.id));

        if (addedDuringLoad.length === 0) {
          return normalizedLoadedAnnotations;
        }

        const loadedIds = new Set(normalizedLoadedAnnotations.map(annotation => annotation.id));
        const preservedAnnotations = addedDuringLoad.filter(annotation => !loadedIds.has(annotation.id));
        return [...normalizedLoadedAnnotations, ...preservedAnnotations];
      });
    };

    const clearLoadedAnnotations = () => {
      if (generation !== cloudAnnotationDraftGenerationRef.current || openingRequest !== pdfOpenRequestRef.current) return;
      localAnnotationDraftFullCheckpointVersionRef.current += 1;
      setAnnotations(prev => prev.filter(annotation => !annotationIdsAtLoadStart.has(annotation.id)));
    };

    try {
      const payload = await readPdfMetadata(file, {useWorker: !isElectron()});
      if (generation !== cloudAnnotationDraftGenerationRef.current || openingRequest !== pdfOpenRequestRef.current) return;
      if (!payload.error) void suggestPdfOptimization(payload.optimizationHint,
        () => generation === cloudAnnotationDraftGenerationRef.current && openingRequest === pdfOpenRequestRef.current);
      const {keywordString, hasImageAnnotations} = payload;
      let {annotationData, loadMethod} = payload;
      let loadedAnnotationResult = payload.error ? {error: payload.error} : null;
      if (payload.error) {
        const error = new Error(payload.error);
        message.warning('PDF 标注附件读取失败，可通过“恢复草稿”选择本机或云端版本');
        console.warn('读取当前 PDF 附件失败:', error);
      }

      if (!annotationData && keywordString && keywordString.includes('ANNOTATION_DATA:')) {
        try {
          // 解析格式：ANNOTATION_DATA:工具名称:版本:JSON数据 或 ANNOTATION_DATA:工具名称:版本:ATTACHMENT
          const annotationMatch = keywordString.match(/ANNOTATION_DATA:([^:]+):([^:]+):(.+)/);
          if (annotationMatch) {
            const [, toolName, toolVersion, jsonData] = annotationMatch;
            if (toolName === 'PDF标注查看器' && jsonData !== 'ATTACHMENT') {
              // 从Keywords字段解析标注数据
              annotationData = JSON.parse(jsonData);
              loadMethod = 'keywords';
              console.log(`✅ 成功从PDF Keywords读取 ${annotationData.annotations?.length || 0} 个标注`);
            }
          }
        } catch (parseError) {
          console.error('❌ 解析Keywords中的标注数据失败:', parseError);
        }
      }
      
      // 处理加载到的标注数据
      if (annotationData && annotationData.version && annotationData.annotations) {
        const keepsOriginal = hasImageAnnotations && annotationData.annotations.length > 0;
        if (keepsOriginal) {
          await new Promise((resolve) => {
            Modal.info({
              title: '原图内容将保留',
              content: '原图内容不会隐藏，已有标注可能与可编辑标注重叠。',
              okText: '继续加载',
              onOk: () => resolve(),
              onCancel: () => resolve(),
            });
          });
        }
        const processedAnnotations = annotationData.annotations.map(ann => ({
          ...ann,
          isUploaded: true
        }));
        loadedAnnotationResult = {
          source: loadMethod === 'attachment' ? 'PDF附件' : 'PDF元数据',
          annotations: processedAnnotations,
          updatedAt: annotationData.updatedAt || annotationData.savedAt || annotationData.serverSavedAt || annotationData.timestamp || null
        };
        applyLoadedAnnotations(processedAnnotations);
        message.success(`已加载 ${processedAnnotations.length} 个可编辑标注${keepsOriginal ? '，原图内容保留' : ''}。`);
      } else if (keywordString && keywordString.includes('ANNOTATION_DATA:')) {
        // 有标记但无法读取数据
        console.log('📄 检测到标注标记但无法读取数据');
              clearLoadedAnnotations();
      } else {
        console.log('📄 PDF中未发现标注数据');
        // 清空现有标注
        clearLoadedAnnotations();
      }
      return loadedAnnotationResult;
    } catch (error) {
      if (error?.name === 'AbortError') return;
      console.error('❌ 读取PDF元数据失败:', error);
      message.warning('PDF 内标注读取失败，可重新打开 PDF 或通过“恢复草稿”查询本机和云端版本');
      clearLoadedAnnotations();
      return {error: error.message};
    }
  }, [suggestPdfOptimization]);

  // 性能优化：提前声明需要在键盘事件中使用的函数
  const getDraftUpdatedTime = draftTime;

  const formatDraftTime = useCallback((draft) => {
    const time = getDraftUpdatedTime(draft);
    return time ? new Date(time).toLocaleString() : '未知';
  }, [getDraftUpdatedTime]);

  const restoreAnnotationDraftData = useCallback((draft, sourceLabel = '草稿') => {
    const validation = validateRecoveryDraft(draft);
    if (!validation.valid) throw new Error(validation.reason);

    setAnnotations(normalizeTextRectangleAnnotations(draft.annotations));
    setBatchSequenceDraftState(draft.batchSequenceState || null);
    setCurrentPage(draft.currentPage || 1);
    setScale(draft.scale || 1);
    annotationDraftDirtyRef.current = true;
    annotationEditRevisionRef.current += 1;
    draftSaveHealthRef.current.edited(annotationEditRevisionRef.current);
    localAnnotationDraftFullCheckpointVersionRef.current += 1;
    setCloudAnnotationDraftStatus('pending');
    message.success(`已恢复 ${draft.annotations.length} 条${sourceLabel}标注`);
    return true;
  }, []);

  const maybeRestoreCloudAnnotationDraft = useCallback(async (selectedFileInfo, pdfDraftSummary = null, localDraft = null) => {
    if (isElectron() || !selectedFileInfo?.fingerprint) return false;
    const fileInfo = getCurrentProjectDraftFileInfo(selectedFileInfo);
    const prefetched = cloudRecoveryPrefetchRef.current;
    const generation = cloudAnnotationDraftGenerationRef.current;
    const cloudState = await (prefetched?.fingerprint === fileInfo.fingerprint ? prefetched.promise
      : loadCloudAnnotationDraft(fileInfo.fingerprint, fileInfo.recoveryUserKey)
        .then(draft => ({draft})).catch(error => ({error: error.message})));
    if (generation !== cloudAnnotationDraftGenerationRef.current) return false;
    if (cloudState.error) setCloudAnnotationDraftStatus('error');
    const matchingCloud = cloudState.draft && isSamePdfDraftFile(cloudState.draft.fileInfo, fileInfo);
    const matchingLocal = localDraft && isSamePdfDraftFile(localDraft.fileInfo, fileInfo);
    if (!matchingCloud && !matchingLocal) {
      cloudRecoveryPrefetchRef.current = null;
      if (cloudState.error) message.warning('云端草稿查询失败，可点击“恢复草稿”重新查询');
      return false;
    }
    return new Promise(resolve => {
      recoveryCompletionRef.current?.(false);
      recoveryCompletionRef.current = resolve;
      setRecoveryDialog({open: true, fileInfo,
        localDraft: matchingLocal ? localDraft : null, cloudState, pdfSummary: pdfDraftSummary,
        onFinished: resolve});
    });
  }, [formatDraftTime, getDraftUpdatedTime, restoreAnnotationDraftData, getCurrentProjectDraftFileInfo]);

  const handleFileSelect = useCallback(async (file, options = {}) => {
    const openingRequest = ++pdfOpenRequestRef.current;
    let openingGeneration = null;
    const isCurrentOpening = () => openingRequest === pdfOpenRequestRef.current &&
      (openingGeneration === null || openingGeneration === cloudAnnotationDraftGenerationRef.current);
    cancelPdfMetadataRead();
    releaseIdleDraftWorker();
    // 性能监控：记录开始时间
    const startTime = Date.now();

    // 撤销命令的闭包可能持有上一份 PDF 的完整标注数组。切换文档时
    // 立即释放旧历史，避免连续处理多个大项目后仍保留旧文档对象。
    undoRedoSystem.clearHistory();

    // 更新PDF状态
    const fileName = file instanceof File ? file.name.replace(/\.pdf$/i, '') : '';
    // Inspect recovery data before resetting runtime state; opening a PDF is
    // not consent to discard an interrupted browser download's checkpoint.
    const openingDraft = !isElectron() && !options.preserveDraft
      ? await loadLatestAnnotationDraft()
      : options.localDraft || null;
    if (!isCurrentOpening()) return;
    resetAnnotationDraftState();
    pdfDraftSummaryRef.current = null;
    openingGeneration = cloudAnnotationDraftGenerationRef.current;
    currentPdfDraftInfoRef.current = null;
    cloudRecoveryPrefetchRef.current = null;
    setAnnotations([]);
    setBatchSequenceDraftState(null);
    setTotalPages(0);
    setPdfArrayBuffer(null);
    setPdfFilePath(null);

    setPdfFile(file);
    setPdfFileName(fileName);
    
    // 立即读取文件内容为ArrayBuffer，避免后续权限问题
    // ⚠️ 重要：这会替换旧的pdfArrayBuffer缓存，确保使用最新的PDF内容
    try {
      let arrayBuffer;
      if (file instanceof File) {
        if (file.size <= MAX_RESIDENT_PDF_BUFFER_BYTES) {
          arrayBuffer = await file.arrayBuffer();
          if (!isCurrentOpening()) return;
          console.log('✅ 已读取PDF文件内容到内存，大小:', (arrayBuffer.byteLength / 1024 / 1024).toFixed(2), 'MB');
        } else {
          // React-PDF already owns the data needed for viewing. Keeping a
          // second complete ArrayBuffer for a large file can consume hundreds
          // of MB (and much more after parsing) for the lifetime of the tab.
          console.log('♻️ 大PDF不保留第二份常驻ArrayBuffer，导出时按需读取:', {
            name: file.name,
            sizeMB: (file.size / 1024 / 1024).toFixed(2)
          });
        }
      } else if (typeof file === 'string') {
        // 如果是URL，需要fetch获取
        const response = await fetch(file);
        if (!isCurrentOpening()) return;
        arrayBuffer = await response.arrayBuffer();
        if (!isCurrentOpening()) return;
        console.log('✅ 已从URL读取PDF内容到内存');
      }
      if (arrayBuffer) {
        await warnIfPdfEncrypted(arrayBuffer, fileName || (file instanceof File ? file.name : 'PDF文件'));
      }
      if (!isCurrentOpening()) return;
      setPdfArrayBuffer(arrayBuffer || null);
      window.__luotuPdfResidentBufferInfo = {
        fileBytes: Number(file?.size || arrayBuffer?.byteLength || 0),
        retainedArrayBufferBytes: Number(arrayBuffer?.byteLength || 0),
        largeFileOnDemand: Boolean(file instanceof File && file.size > MAX_RESIDENT_PDF_BUFFER_BYTES),
        recordedAt: Date.now()
      };
      if (!isElectron()) {
        const info = await buildPdfDraftFileInfo(file, arrayBuffer || null);
        if (!isCurrentOpening()) return;
        currentPdfDraftInfoRef.current = info;
      }
    } catch (error) {
      if (!isCurrentOpening()) return;
      console.error('❌ 读取PDF文件内容失败:', error);
      setPdfArrayBuffer(null);
      if (!isElectron()) {
        const info = await buildPdfDraftFileInfo(file);
        if (!isCurrentOpening()) return;
        currentPdfDraftInfoRef.current = info;
      }
    }
    
    // 保存文件路径（如果存在）
    if (file && file.path) {
      setPdfFilePath(file.path);
      // 保存到全局变量，供OCR功能使用
      window.__lastOpenedPdfPath__ = file.path;
      console.log('✅ 已保存PDF路径到全局变量:', file.path);
      // 保存路径到主进程配置，以便下次启动时自动加载
      if (window.electronAPI && typeof window.electronAPI.setCurrentPdfPath === 'function') {
        try {
          await window.electronAPI.setCurrentPdfPath(file.path);
          if (!isCurrentOpening()) return;
          console.log('✅ 已保存PDF路径到配置:', file.path);
        } catch (error) {
          if (!isCurrentOpening()) return;
          console.warn('⚠️ 保存PDF路径失败:', error);
        }
      }
    } else {
      setPdfFilePath(null);
      window.__lastOpenedPdfPath__ = null;
    }
    
    // 🌐 Web端：保存PDF文件对象到全局变量，供OCR功能使用
    if (file instanceof File || file instanceof Blob) {
      window.__lastOpenedPdfFile__ = file;
      window.__currentPdfFile__ = file;  // 供矢量提取使用
      console.log('✅ [Web] 已保存PDF文件对象到全局变量:', file.name || 'blob');
    } else {
      window.__lastOpenedPdfFile__ = null;
      window.__currentPdfFile__ = null;
    }
    setCurrentPage(1);

    // 重置搜索状态
    setSearchText('');
    setSearchResults([]);
    setCurrentSearchIndex(-1);

    // 重置所有页面的识别状态
    setPageRecognitionData({});

    if (currentPdfDraftInfoRef.current) {
      const info = currentPdfDraftInfoRef.current;
      currentPdfDraftInfoRef.current = {...info, recoveryUserKey: info.recoveryUserKey || getAnnotationDraftUserKey()};
      const scopedInfo = getCurrentProjectDraftFileInfo(currentPdfDraftInfoRef.current);
      if (!options.skipCloudDraftPrompt) {
        cloudRecoveryPrefetchRef.current = {fingerprint: scopedInfo.fingerprint,
          promise: loadCloudAnnotationDraft(scopedInfo.fingerprint, scopedInfo.recoveryUserKey)
            .then(draft => ({draft})).catch(error => ({error: error.message}))};
        const matchingLocalDraft = isSamePdfDraftFile(openingDraft?.fileInfo, scopedInfo) ? openingDraft : null;
        const restored = await maybeRestoreCloudAnnotationDraft(currentPdfDraftInfoRef.current, null, matchingLocalDraft);
        if (!isCurrentOpening()) return;
        if (restored) return openingRequest;
      }
    }
    if (!options.skipPdfMetadata) {
      const summary = await loadAnnotationsFromPDFMetadata(file);
      if (!isCurrentOpening()) return;
      pdfDraftSummaryRef.current = summary;
    }

    // 性能监控：记录加载时间
    const loadTime = Date.now() - startTime;
    if (loadTime > 1000) {
      console.warn(`⚠️ PDF加载耗时较长: ${loadTime}ms`);
    }

    // 更新性能引用
    performanceRef.current.lastUpdateTime = Date.now();
    return openingRequest;
  }, [getDraftUpdatedTime, restoreAnnotationDraftData, loadAnnotationsFromPDFMetadata, maybeRestoreCloudAnnotationDraft, performanceRef, resetAnnotationDraftState, undoRedoSystem, warnIfPdfEncrypted]);


  const handleOpenPDFClick = useCallback(async () => {
    try {
      console.log('📂 打开PDF文件对话框...');
      console.log('🌐 运行环境:', isElectron() ? 'Electron' : 'Web');
      
      // 使用文件适配器（自动适配 Electron 和 Web 环境）
      const result = await fileAdapter.openPDF();

      const project = await requestH3ProjectSelection();
      if (!project) {
        return;
      }
      
      console.log('✅ 文件选择成功:', result.fileName);
      
      // 处理选中的文件（先等待完成，再补充 Electron 特有的路径/字节设置）
      if (!isElectron() && result.canWriteBack === false && result.fallbackReason) {
        message.warning(`${result.fallbackReason}，保存时会下载新 PDF。`);
      }
      const openingRequest = await handleFileSelect(result.file);
      if (!openingRequest || openingRequest !== pdfOpenRequestRef.current) return;

      // Electron 环境：fileAdapter.openPDF 通过 openFile API 返回了真实路径和字节数据
      // handleFileSelect 只接收 file 参数，对字符串路径无法提取 filePath，
      // 且字符串 fetch 在 Electron 中通常会失败导致 pdfArrayBuffer 被置 null。
      // 在 handleFileSelect 完成后覆盖，确保 pdfFilePath 和 pdfArrayBuffer 正确。
      if (isElectron() && result.filePath && !result.filePath.startsWith('blob:')) {
        setPdfFilePath(result.filePath);
        window.__lastOpenedPdfPath__ = result.filePath;
        console.log('✅ 已从 openFile 结果设置 pdfFilePath:', result.filePath);
        if (result.arrayBuffer) {
          // IPC 传来的 buffer 是 Uint8Array，需转为独立 ArrayBuffer
          const uint8 = new Uint8Array(result.arrayBuffer);
          const ab = uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength);
          setPdfArrayBuffer(ab);
          console.log('✅ 已从 openFile 结果设置 pdfArrayBuffer');
        }
      }
      
    } catch (error) {
      // 用户取消选择不显示错误
      if (error.message.includes('取消')) {
        console.log('ℹ️ 用户取消选择文件');
      } else {
        console.error('❌ 打开文件失败:', error);
        message.error('打开文件失败: ' + error.message);
      }
    }
  }, [handleFileSelect, requestH3ProjectSelection]);

  const handleRestoreAnnotationDraft = useCallback(async (draft, sourceLabel = '本机草稿') => {
    if (!draft) {
      return;
    }

    try {
      const validation = validateRecoveryDraft(draft);
      if (!validation.valid) throw new Error(validation.reason);
      if (pdfFile && currentPdfDraftInfoRef.current && isSamePdfDraftFile(draft.fileInfo, getCurrentProjectDraftFileInfo(currentPdfDraftInfoRef.current))) {
        const pageCount = currentPdfDraftInfoRef.current.pageCount || totalPages;
        if (pageCount && draft.totalPages && Number(pageCount) !== Number(draft.totalPages)) throw new Error('草稿页数与当前 PDF 不一致，请选择对应图纸');
        const generation = cloudAnnotationDraftGenerationRef.current;
        await flushAnnotationDraft();
        if (generation !== cloudAnnotationDraftGenerationRef.current) throw new Error('图纸已切换，请重新选择恢复版本');
        return restoreAnnotationDraftData(draft, sourceLabel);
      }
      if (draft.project?.projectName || draft.fileInfo?.projectName) {
        const restoredProject = {
          name: draft.project?.projectName || draft.fileInfo?.projectName,
          label: draft.project?.projectName || draft.fileInfo?.projectName,
          value: draft.project?.projectId || draft.fileInfo?.projectId || `restored:${draft.project?.projectName || draft.fileInfo?.projectName}`,
          manual: Boolean(draft.project?.projectManual)
        };
        selectedH3ProjectRef.current = restoredProject;
        window.__selectedH3Project__ = restoredProject;
      }
      const result = await fileAdapter.openPDF();
      const selectedFileInfo = await buildPdfDraftFileInfo(result.file, result.arrayBuffer);

      if (!isSamePdfDraftFile(draft.fileInfo, selectedFileInfo)) {
        message.error('选择的 PDF 与草稿记录不匹配，请选择原来的 PDF 文件');
        return false;
      }

      const openingRequest = await handleFileSelect(result.file, { preserveDraft: true, skipCloudDraftPrompt: true, skipPdfMetadata: true });
      if (!openingRequest || openingRequest !== pdfOpenRequestRef.current) return false;
      currentPdfDraftInfoRef.current = {...selectedFileInfo, recoveryUserKey: draft.fileInfo?.recoveryUserKey || selectedFileInfo.recoveryUserKey || getAnnotationDraftUserKey()};
      return restoreAnnotationDraftData(draft, sourceLabel);
    } catch (error) {
      if (error?.message?.includes('取消')) {
        return false;
      }
      console.error('恢复标注草稿失败:', error);
      message.error(`恢复标注草稿失败: ${error.message}`);
      return false;
    }
  }, [handleFileSelect, restoreAnnotationDraftData, getCurrentProjectDraftFileInfo, pdfFile, totalPages, flushAnnotationDraft]);

  const handleOpenDraftRecovery = useCallback(() => {
    const fileInfo = getCurrentProjectDraftFileInfo(currentPdfDraftInfoRef.current);
    setRecoveryDialog(current => current.open ? current : {open: true, fileInfo, pdfSummary: pdfDraftSummaryRef.current});
  }, [getCurrentProjectDraftFileInfo]);
  const handleCloseDraftRecovery = useCallback(restored => {
    const finish = recoveryCompletionRef.current;
    recoveryCompletionRef.current = null;
    cloudRecoveryPrefetchRef.current = null;
    setRecoveryDialog({open: false});
    finish?.(restored);
  }, []);
  startupRecoveryHandlersRef.current = {restore: handleRestoreAnnotationDraft};

  useEffect(() => {
    if (isElectron() || startupDraftPromptShownRef.current) {
      return;
    }

    let active = true;

    loadLatestAnnotationDraft().then((draft) => {
      if (!active || !draft) {
        return;
      }

      latestAnnotationDraftRef.current = draft;
      startupDraftPromptShownRef.current = true;
      Modal.confirm({
        title: '发现未保存的标注草稿',
        content: (
          <div>
            <p>上次可能未正常保存，已找到最近一个 PDF 的标注草稿。</p>
            <p>
              文件：{draft.fileInfo?.name || draft.fileName || '未知 PDF'}，
              标注：{draft.annotations?.length || 0} 条
            </p>
            <p>请选择原 PDF 文件后恢复标注，也可以稍后从“恢复草稿”入口继续；关闭提示不会删除草稿。</p>
          </div>
        ),
        okText: '选择原 PDF 并恢复',
        cancelText: '稍后恢复',
        onOk: () => startupRecoveryHandlersRef.current.restore(draft),
      });
    }).catch(error => { if (active) console.warn('启动草稿检查失败，可通过恢复入口重试:', error); });

    return () => {
      active = false;
    };
  }, []);

  return {
    handleFileSelect,
    handleOpenPDFClick,
    handleRestoreAnnotationDraft,
    handleOpenDraftRecovery,
    handleCloseDraftRecovery,
  };
}
