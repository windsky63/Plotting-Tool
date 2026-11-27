import useWorkspaceShortcuts from './hooks/workspace/useWorkspaceShortcuts';
import usePdfSaveExport from './hooks/workspace/usePdfSaveExport';
import usePdfDocumentOpening from './hooks/workspace/usePdfDocumentOpening';
import useScaffoldAnnotations from './hooks/workspace/useScaffoldAnnotations';
import usePdfDocumentState from './hooks/workspace/usePdfDocumentState';
import usePdfFileDrop from './hooks/workspace/usePdfFileDrop';
import useAnnotationDraftPersistence from './hooks/workspace/useAnnotationDraftPersistence';
import useAnnotationEditing from './hooks/workspace/useAnnotationEditing';
import useOcrWorkflow from './hooks/workspace/useOcrWorkflow';
import useWeldAiTraining from './hooks/workspace/useWeldAiTraining';
import useEditablePdfTools from './hooks/workspace/useEditablePdfTools';
import useTritiumUpload from './hooks/workspace/useTritiumUpload';
import useAnnotationExcelExport from './hooks/workspace/useAnnotationExcelExport';
import useOcrDiagnosis from './hooks/workspace/useOcrDiagnosis';
import useRecognitionExport from './hooks/workspace/useRecognitionExport';
import useMaterialBinding from './hooks/workspace/useMaterialBinding';
import { getAnnotationOrigin, buildOriginCounts, buildLayoutQualitySnapshot } from './utils/annotationQuality';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { AppContainer, DragOverlay, DragOverlayText, ReplaceDragFrame, ReplaceDragBadge, ContentContainer, MainContent } from './components/workspace/WorkspaceStyles';
import { ConfigProvider, message, Modal, Form, Input, InputNumber, Button } from 'antd';

import zhCN from 'antd/locale/zh_CN';
import PDFViewer from './components/PDFViewer';
import Toolbar from './components/Toolbar';

import PdfExportProgress from './components/PdfExportProgress';
import DraftRecoveryModal from './components/DraftRecoveryModal';
import DraftSaveStatus from './components/DraftSaveStatus';

import AnnotationRulesPanel from './components/AnnotationRulesPanel';
import StatsPanel from './components/StatsPanel';
import H3yunUploadModal from './components/H3yunUploadModal';
import VisualizationPanel from './components/VisualizationPanel';
import WelcomeScreen from './components/WelcomeScreen';
import { OCRProgressModal, OCRResultsTable } from './components/OCR';
import { OCRProvider, useOCRContext } from './contexts/OCRContext';
import { ocrService } from './services/ocrService';
import auditLogService from './services/auditLogService';
import weldAiService from './services/weldAiService';

import { useUndoRedo } from './hooks/useUndoRedo';

import './App.css';
// 平台适配器
import { isElectron, logPlatformInfo } from './utils/platformDetect';

import { getNextPipeSegmentLabel } from './utils/pipeSegmentUtils';

import { saveAutomaticLayoutLog } from './utils/bookmarkLogger';
import { buildAnnotationReplacementPlan } from './utils/batchAnnotationReplacementUtils';

import {
  createPageAnnotationIndex,
  getPageAnnotationRevision,
  getPageAnnotations
} from './utils/pageAnnotationIndex';
import { DEFAULT_TEXT_RECTANGLE_FRAME_SIZE, normalizeTextRectangleAnnotation } from './utils/textRectangleFrame';
import {
  CANVAS_PERFORMANCE_STORAGE_KEY,
  normalizeCanvasPerformanceMode
} from './utils/canvasPerformanceProfiles';
import { PAGE_RENDERING_STORAGE_KEY, normalizePageRenderingMode } from './utils/pageRenderingMode';
// 内存监控
import memoryMonitor from './utils/memoryMonitor';
// 使用CDN加载的全局变量
const XLSX = window.XLSX;
const SHENYUAN_UIO_PROJECT_ID = 'b4e684e7-b75e-4bde-87a6-001c7dcdab9c';
const MAX_RESIDENT_PDF_BUFFER_BYTES = 64 * 1024 * 1024;
const usesPageScopedMaterials = (project = {}) => (
  String(project.projectId || '').trim() === SHENYUAN_UIO_PROJECT_ID ||
  String(project.projectName || '').includes('申远')
);

// The status heartbeats run independently of annotation work. Returning the
// previous object when nothing changed prevents a 30-second health response
// from rerendering a large PDF annotation workspace.
const setServiceStatusIfChanged = (setter, nextStatus) => {
  setter(previous => (
    previous?.status === nextStatus.status &&
    previous?.message === nextStatus.message &&
    previous?.isReady === nextStatus.isReady
      ? previous
      : nextStatus
  ));
};
const DRAG_REPLACE_HINT_TIMEOUT = 3000;

class RulesPanelErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('右侧标注管理栏渲染失败，已自动收起：', error, info);
    this.props.onError?.(error);
  }

  componentDidUpdate(previousProps) {
    if (
      this.state.hasError &&
      previousProps.resetKey !== this.props.resetKey &&
      this.props.resetKey === false
    ) {
      this.setState({ hasError: false });
    }
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

// 内部App组件，可以使用OCR Context
function AppContent() {
  // 使用OCR Context
  const ocrContext = useOCRContext();
  const { handleBatchOCR } = ocrContext;
  const checkWebOcrReady = useCallback(async () => {
    const mineruBaseUrl = await ocrService.getMineruBaseUrl();
    try {
      const response = await fetch(`${mineruBaseUrl}/health`, {
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) {
        return { available: false, ready: false, source: 'mineru', url: `${mineruBaseUrl}/health` };
      }
      const healthData = await response.json();
      return {
        available: true,
        ready: Boolean(healthData.ready),
        source: 'mineru',
        url: `${mineruBaseUrl}/health`,
        error: healthData.error || ''
      };
    } catch (mineruError) {
      return {
        available: false,
        ready: false,
        source: 'mineru',
        url: `${mineruBaseUrl}/health`,
        error: mineruError.message
      };
    }
  }, []);

  // 平台检测和OCR服务初始化
  useEffect(() => {
    const initializeApp = async () => {
      try {
        // 打印平台信息
        console.log('🎉 PDF 单线图焊口预制标注工具启动');
        logPlatformInfo();
        
        // 初始化OCR服务
        console.log('🚀 开始初始化OCR服务...');
        await ocrService.initialize();
        console.log('✅ OCR服务初始化完成');
        // Resume locally queued/accepted training samples after startup and
        // whenever the browser reports that the network is back online.
        weldAiService.startQueueRecovery();
        
        // Web 环境提示
        if (!isElectron()) {
          console.log('💡 Web模式提示:');
          console.log('  - 文件通过上传/拖放打开');
          console.log('  - 保存将下载到浏览器默认下载目录');
          console.log('  - OCR功能需要本地OCR服务运行');
          console.log('  - 所有标注功能正常可用');
        }
        
      } catch (error) {
        console.error('❌ 应用初始化失败:', error);
        console.error('💡 这可能影响OCR功能的使用，请查看上方的详细错误信息');
      }
    };

    initializeApp();
  }, []);
  const documentState = usePdfDocumentState();
  const {
    pdfFile,
    pdfDocumentForBatchSizing,
    setPdfDocumentForBatchSizing,
    pdfFileName,
    pdfFilePath,
    currentPage,
    setCurrentPage,
    totalPages,
    setTotalPages,
    scale,
    setScale,
    setPageSize,
  } = documentState;

  const [weldAiSampleSubmitting, setWeldAiSampleSubmitting] = useState(false);
  const [weldAiSampleExporting, setWeldAiSampleExporting] = useState(false);

  const [pageRenderingMode, setPageRenderingMode] = useState(() => {
    try {
      return normalizePageRenderingMode(localStorage.getItem(PAGE_RENDERING_STORAGE_KEY));
    } catch (error) {
      return normalizePageRenderingMode(null);
    }
  });
  const [canvasPerformanceMode, setCanvasPerformanceMode] = useState(() => {
    try {
      return normalizeCanvasPerformanceMode(localStorage.getItem(CANVAS_PERFORMANCE_STORAGE_KEY));
    } catch (error) {
      return 'smooth';
    }
  });
  const selectedH3ProjectRef = useRef(null);

  useEffect(() => {
    setPdfDocumentForBatchSizing(null);
  }, [pdfFile]);

  const getCurrentProjectContext = useCallback(() => {
    const project = selectedH3ProjectRef.current || window.__selectedH3Project__ || null;
    if (!project) return {};
    const projectName = String(project.name || project.label || '').trim();
    const projectId = String(project.value || project.ObjectId || project.BizObjectId || '').trim();
    return {
      projectId,
      projectName,
      projectManual: Boolean(project.manual)
    };
  }, []);

  const sanitizeDraftKeyPart = useCallback((value) => String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .slice(0, 48), []);

  const getCurrentProjectDraftFileInfo = useCallback((fileInfo) => {
    const project = getCurrentProjectContext();
    if (!fileInfo?.fingerprint || !project.projectId) {
      return fileInfo;
    }
    const safeProjectId = sanitizeDraftKeyPart(project.projectId);
    return {
      ...fileInfo,
      originalFingerprint: fileInfo.originalFingerprint || fileInfo.fingerprint,
      fingerprint: `${sanitizeDraftKeyPart(fileInfo.originalFingerprint || fileInfo.fingerprint)}_project_${safeProjectId}`.slice(0, 128),
      projectId: safeProjectId,
      originalProjectId: project.projectId,
      projectName: project.projectName
    };
  }, [getCurrentProjectContext, sanitizeDraftKeyPart]);

  const getCurrentProjectFileNamePart = useCallback(() => {
    const projectName = getCurrentProjectContext().projectName;
    return projectName
      ? projectName.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 80)
      : '';
  }, [getCurrentProjectContext]);

  // Quality finalization callbacks below depend on these states, so they must
  // be initialized before those callbacks are created during the first render.
  const [annotations, setAnnotations] = useState([]);
  const annotationPageIndexRef = useRef(null);
  const annotationPageIndex = useMemo(() => {
    const nextIndex = createPageAnnotationIndex(annotations, annotationPageIndexRef.current);
    annotationPageIndexRef.current = nextIndex;
    return nextIndex;
  }, [annotations]);
  const currentPageAnnotations = getPageAnnotations(annotationPageIndex, currentPage);
  const currentPageAnnotationRevision = getPageAnnotationRevision(annotationPageIndex, currentPage);
  const [weldStats, setWeldStats] = useState({
    batchAdded: 0,
    deleted: 0,
    modified: 0,
    manuallyAdded: 0
  });

  const logAuditEvent = useCallback((action, payload = {}) => {
    const project = getCurrentProjectContext();
    auditLogService.log(action, {
      pdfFileName,
      page: currentPage,
      ...project,
      ...payload
    });
  }, [pdfFileName, currentPage, getCurrentProjectContext]);
  const activeWorkRef = useRef({
    sessionId: '',
    storageKey: '',
    activeMs: 0,
    reportedMs: 0,
    lastTickAt: 0,
    lastActivityAt: 0
  });
  const accumulateActiveWork = useCallback(() => {
    const state = activeWorkRef.current;
    if (!state.sessionId || !state.lastTickAt) return state.activeMs || 0;
    const now = Date.now();
    const elapsed = Math.max(0, now - state.lastTickAt);
    const multiPageRecognitionActive = window.__luotuMultiPagePreparationActive__ === true;
    const manualActivityActive = document.visibilityState === 'visible' &&
      now - state.lastActivityAt <= 60 * 1000;
    if (multiPageRecognitionActive) {
      // Recognition time is occupied wall-clock time. Do not cap it or depend
      // on page visibility because background tabs throttle JavaScript timers.
      state.activeMs += elapsed;
    } else if (manualActivityActive) {
      state.activeMs += Math.min(elapsed, 15 * 1000);
    }
    state.lastTickAt = now;
    if (state.storageKey) {
      try {
        window.sessionStorage.setItem(`${state.storageKey}:activeMs`, String(Math.round(state.activeMs)));
      } catch {
        // Work-time persistence must not affect annotation work.
      }
    }
    return state.activeMs;
  }, []);
  const reportActiveWork = useCallback((force = false) => {
    const state = activeWorkRef.current;
    const activeMs = Math.round(accumulateActiveWork());
    const deltaMs = Math.max(0, activeMs - Number(state.reportedMs || 0));
    if (!state.sessionId || (!force && deltaMs < 10 * 1000) || deltaMs <= 0) return activeMs;
    const project = getCurrentProjectContext();
    auditLogService.log('layout_work_active', {
      pdfFileName,
      ...project,
      count: 1,
      sessionId: state.sessionId,
      activeDeltaMs: deltaMs
    });
    state.reportedMs = activeMs;
    if (state.storageKey) {
      try {
        window.sessionStorage.setItem(`${state.storageKey}:reportedMs`, String(activeMs));
      } catch {
        // Work-time reporting must not affect annotation work.
      }
    }
    return activeMs;
  }, [accumulateActiveWork, getCurrentProjectContext, pdfFileName]);

  useEffect(() => {
    if (!pdfFileName) {
      activeWorkRef.current = { sessionId: '', storageKey: '', activeMs: 0, reportedMs: 0, lastTickAt: 0, lastActivityAt: 0 };
      return undefined;
    }
    const storageKey = `luotu_quality_session:${pdfFileName}`;
    let sessionId = '';
    let activeMs = 0;
    let reportedMs = 0;
    try {
      sessionId = window.sessionStorage.getItem(storageKey) || '';
      activeMs = Number(window.sessionStorage.getItem(`${storageKey}:activeMs`) || 0);
      reportedMs = Number(window.sessionStorage.getItem(`${storageKey}:reportedMs`) || 0);
      if (!sessionId) {
        sessionId = `quality-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        window.sessionStorage.setItem(storageKey, sessionId);
      }
    } catch {
      sessionId = `quality-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    }
    const now = Date.now();
    activeWorkRef.current = {
      sessionId,
      storageKey,
      activeMs: Number.isFinite(activeMs) ? Math.max(0, activeMs) : 0,
      reportedMs: Number.isFinite(reportedMs) ? Math.max(0, reportedMs) : 0,
      lastTickAt: now,
      lastActivityAt: now
    };
    const markActivity = () => {
      accumulateActiveWork();
      activeWorkRef.current.lastActivityAt = Date.now();
    };
    const handleMultiPageRecognitionTiming = event => {
      // Settle the interval using the previous state before switching it. This
      // records the full recognition duration even if the tab was minimized.
      accumulateActiveWork();
      window.__luotuMultiPagePreparationActive__ = event?.detail?.active === true;
      activeWorkRef.current.lastTickAt = Date.now();
    };
    const activityEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    activityEvents.forEach(eventName => window.addEventListener(eventName, markActivity, { passive: true }));
    window.addEventListener('multi-page-recognition-timing', handleMultiPageRecognitionTiming);
    const accumulateIntervalId = window.setInterval(accumulateActiveWork, 10 * 1000);
    const reportIntervalId = window.setInterval(() => reportActiveWork(false), 60 * 1000);
    return () => {
      reportActiveWork(true);
      window.clearInterval(accumulateIntervalId);
      window.clearInterval(reportIntervalId);
      activityEvents.forEach(eventName => window.removeEventListener(eventName, markActivity));
      window.removeEventListener('multi-page-recognition-timing', handleMultiPageRecognitionTiming);
    };
  }, [pdfFileName, accumulateActiveWork, reportActiveWork]);
  const logLayoutQualityFinalization = useCallback((completionType) => {
    const activeMs = Math.round(reportActiveWork(true));
    const quality = buildLayoutQualitySnapshot(annotations, weldStats);
    if (quality.initialAutoCount <= 0 && quality.manualCorrectionCount <= 0) return;
    logAuditEvent('layout_quality_finalize', {
      count: 1,
      sessionId: activeWorkRef.current.sessionId,
      completionType,
      totalPages,
      annotationCount: annotations.length,
      manualActiveMs: activeMs,
      ...quality
    });
  }, [annotations, weldStats, logAuditEvent, reportActiveWork, totalPages]);
  const logAnnotationSnapshot = useCallback((reason) => {
    logAuditEvent('annotation_snapshot', {
      count: 1,
      reason,
      annotationCount: annotations.length,
      originCounts: buildOriginCounts(annotations),
      totalPages
    });
  }, [annotations, logAuditEvent, totalPages]);
  const loggedPdfOpenRef = useRef('');

  useEffect(() => {
    if (!pdfFileName || !totalPages) return;
    const key = `${pdfFileName}:${totalPages}`;
    if (loggedPdfOpenRef.current === key) return;
    loggedPdfOpenRef.current = key;
    setWeldStats({ batchAdded: 0, deleted: 0, modified: 0, manuallyAdded: 0 });
    const project = getCurrentProjectContext();
    auditLogService.log('pdf_open', {
      pdfFileName,
      totalPages,
      pageCount: totalPages,
      count: 1,
      ...project
    });
  }, [pdfFileName, totalPages, getCurrentProjectContext]);

  const [searchText, setSearchText] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [currentSearchIndex, setCurrentSearchIndex] = useState(-1);
  
  // 标注相关状态
  const [annotationMode, setAnnotationMode] = useState(false);
  const [batchSequenceDraftState, setBatchSequenceDraftState] = useState(null);
  const [weldAdjustmentToolbarState, setWeldAdjustmentToolbarState] = useState({
    available: false,
    mode: 'idle',
    handleAction: null
  });
  // 移除currentAnnotationTool状态，因为现在固定为文字标注
  const [annotationColor, setAnnotationColor] = useState('#FF0000'); // 默认红色
  const [annotationFontSize, setAnnotationFontSize] = useState(34); // 默认字体大小为34px
  const [annotationTopFontSize, setAnnotationTopFontSize] = useState(16);
  const [annotationBottomFontSize, setAnnotationBottomFontSize] = useState(34);
  const [annotationFrameSize, setAnnotationFrameSize] = useState(56.7); // 默认框大小对角线
  const [annotationBorderShape, setAnnotationBorderShape] = useState('circle'); // 默认圆形边框
  const [annotationPipeTagRotation, setAnnotationPipeTagRotation] = useState(0);
  const [annotationPipeTagZeroPadCount, setAnnotationPipeTagZeroPadCount] = useState(0);
  
  // 用于存储来自AnnotationRulesPanel的handleEditAnnotation函数引用
  const annotationEditHandlerRef = useRef(null);
  
  // 调试按钮容器的ref，用于Portal渲染
  const debugButtonsContainerRef = useRef(null);
  const pageCacheStatusContainerRef = useRef(null);
  
  // 标注规则相关状态
  const [annotationRules, setAnnotationRules] = useState([]);
  const [activeAnnotationRule, setActiveAnnotationRule] = useState(null);
  const [continuousRuleNumberingEnabled, setContinuousRuleNumberingEnabled] = useState(
    () => localStorage.getItem('continuousRuleNumberingEnabled') === 'true'
  );
  const [continuousRuleNumber, setContinuousRuleNumber] = useState(() => {
    const savedNumber = Number.parseInt(localStorage.getItem('continuousRuleNumber'), 10);
    return Number.isFinite(savedNumber) ? savedNumber : 1;
  });
  const effectiveActiveAnnotationRule = useMemo(() => {
    if (!activeAnnotationRule || !continuousRuleNumberingEnabled) {
      return activeAnnotationRule;
    }
    return {
      ...activeAnnotationRule,
      currentNumber: continuousRuleNumber
    };
  }, [activeAnnotationRule, continuousRuleNumberingEnabled, continuousRuleNumber]);
  const [rulesVisible, setRulesVisible] = useState(false);
  
  // 使用新的撤销重做系统
  const undoRedoSystem = useUndoRedo({ maxHistorySize: 50 });
  
  // 跟踪新添加的标注，防止自动更新产生独立的撤销记录
  const annotationsRef = useRef([]);
  
  const lastSelectedAnnotationIdRef = useRef(null);
  const pdfPointerPositionRef = useRef(null);
  const latestAutoBatchAnnotationRef = useRef(null);
  const previouslyIndexedAnnotationsRef = useRef([]);
  const [selectedAnnotation, setSelectedAnnotation] = useState(null);
  const [selectedAnnotationIds, setSelectedAnnotationIds] = useState([]);

  useEffect(() => {
    annotationsRef.current = annotations;

    const previous = previouslyIndexedAnnotationsRef.current;
    const appendOnly = annotations.length >= previous.length && (
      previous.length === 0 || annotations[previous.length - 1] === previous[previous.length - 1]
    );
    const scanStart = appendOnly ? previous.length : 0;
    if (!appendOnly) latestAutoBatchAnnotationRef.current = null;
    for (let index = scanStart; index < annotations.length; index += 1) {
      const item = annotations[index];
      if (item?.isBatchGenerated && getAnnotationOrigin(item) === 'auto' && item.batchRunId) {
        latestAutoBatchAnnotationRef.current = item;
      }
    }
    previouslyIndexedAnnotationsRef.current = annotations;
  }, [annotations]);

  const handlePdfPointerPositionChange = useCallback((position) => {
    pdfPointerPositionRef.current = position;
  }, []);

  const draftPersistence = useAnnotationDraftPersistence({
    currentPage,
    setBatchSequenceDraftState,
    annotationPageIndex,
    pdfFile,
    getCurrentProjectContext,
    getCurrentProjectDraftFileInfo,
    pdfFileName,
    annotations,
    batchSequenceDraftState,
    scale,
    totalPages,
    undoRedoSystem,
  });
  const {
    currentPageForDraftRef,
    recoveryDialog,
    draftSaveHealthRef,
    markAnnotationDraftDirty,
    handleBatchSequenceStateChange,
    discardLatestAnnotationDraft,
    flushAnnotationDraft,
    handleRetryDraftSave,
  } = draftPersistence;

  const [pipeSegmentMode, setPipeSegmentMode] = useState(false);
  const [pipeSegmentCounter, setPipeSegmentCounter] = useState(0); // 序号计数器，从0开始递增
  const [pipeSegmentStartLetter, setPipeSegmentStartLetter] = useState('A'); // 起始序号（可以是字母、数字或混合）
  const [pipeSegmentFontSize, setPipeSegmentFontSize] = useState(16); // 管段号字体大小

  // 添加强制更新状态
  const [forceUpdateKey, setForceUpdateKey] = useState(0);
  
  // 添加显示模式状态（单页显示）
  const [viewMode, setViewMode] = useState('single');
  
  // 添加模板上传状态
  const [templateUploaded, setTemplateUploaded] = useState(false);
  const [currentTemplate, setCurrentTemplate] = useState(null);
  
  // 添加支架模板状态
  const [scaffoldTemplateUploaded, setScaffoldTemplateUploaded] = useState(false);
  
  // 添加混合模板状态（材料+支架+页码）
  const [mixedTemplateUploaded, setMixedTemplateUploaded] = useState(false);
  
  // 检测是否为混合模板的函数（同时包含材料表区域和支架区域）
  const isMixedTemplate = useCallback((template) => {
    if (!template) return false;
    
    // 混合模板应该同时有材料区域和支架区域
    return template.materialArea && 
           template.scaffoldArea &&
           typeof template.materialArea.x === 'number' &&
           typeof template.scaffoldArea.x === 'number';
  }, []);
  
  // 检测是否为支架模板的函数
  const isScaffoldTemplate = useCallback((template) => {
    if (!template) return false;
    
    // 支架模板应该有支架区域，且材料区域为null或undefined
    return template.scaffoldArea && 
           (template.materialArea === null || template.materialArea === undefined);
  }, []);

  // 添加材料编码功能状态（从localStorage恢复）
  const [enableMaterialEncoding, setEnableMaterialEncoding] = useState(() => {
    try {
      const savedState = localStorage.getItem('enableMaterialEncoding');
      if (savedState !== null) {
        return JSON.parse(savedState);
      }
    } catch (error) {
      // 静默处理错误
    }
    return false;
  });

  // OCR服务状态
  const [ocrServerStatus, setOcrServerStatus] = useState({
    status: 'starting', // starting, ready, error
    message: '正在启动OCR服务...',
    isReady: false

  });

  const [mineruServerStatus, setMineruServerStatus] = useState({
    status: 'starting',
    message: '正在启动MinerU服务...',
    isReady: false
  });

  // 可视化识别相关状态
  const [visualizationPanelVisible, setVisualizationPanelVisible] = useState(false);

  // 按页面管理识别数据和状态 - 使用缓存管理器优化内存
  const [pageRecognitionData, setPageRecognitionData] = useState({}); // 保留作为兼容性（导出等功能）
  const [cacheUpdateTrigger, setCacheUpdateTrigger] = useState(0); // 触发React重渲染

  // 引入页面数据缓存管理器
  const pageCache = useMemo(() => {
    const cache = require('./utils/pageDataCache').default;
    return cache;
  }, []);

  // Only status metadata lives in React. Complete OCR payloads belong to the
  // bounded cache and are reloaded from IndexedDB when a page is revisited.
  useEffect(() => pageCache.subscribe(() => {
    setPageRecognitionData(prev => ({ ...prev }));
    setCacheUpdateTrigger(prev => prev + 1);
  }), [pageCache]);

  useEffect(() => {
    pageCache.reset();
    setPageRecognitionData({});
    setCacheUpdateTrigger(prev => prev + 1);
  }, [pdfFile, pageCache]);

  useEffect(() => {
    let cancelled = false;
    pageCache.showPage(currentPage).catch(error => {
      if (!cancelled) message.warning(`识别结果恢复失败：${error.message}`);
    });
    return () => { cancelled = true; };
  }, [currentPage, pdfFile, pageCache]);

  // 监控页面识别数据变化
  useEffect(() => {
    const cachedPage = pageCache.getPage(currentPage);
    const currentPageData = cachedPage?.data || pageRecognitionData[currentPage]?.data || pageRecognitionData[currentPage];
    if (!currentPageData) {
      handleMaterialRowsChange([], [], currentPage);
      return;
    }

    const normalizePipelineNumber = (value) => String(value || '')
      .replace(/LINE\s*NO\.?\s*[:：]?/ig, '')
      .replace(/管线号\s*[:：]?/g, '')
      .replace(/\s+/g, '')
      .replace(/[^A-Z0-9-]/ig, '')
      .toUpperCase();
    const getPagePipeline = (pageData) => normalizePipelineNumber(
      pageData?.pipelineNumber
      || pageData?.pipeline?.text
      || pageData?.pipeline
      || pageData?.materials?.find(item => item?.pipelineNumber)?.pipelineNumber
    );
    const currentPipeline = getPagePipeline(currentPageData);
    const isShenyuanPageScopedMaterials = usesPageScopedMaterials(getCurrentProjectContext());

    // 申远项目的每一张单线图都带有本页专属材料表。即使相邻页管线号
    // 相同，也不能把材料数量跨页相加；其他项目保持原来的按管线汇总逻辑。
    const pageNumbers = isShenyuanPageScopedMaterials
      ? [currentPage]
      : currentPipeline
      ? Array.from(new Set([
          currentPage,
          ...Object.keys(pageRecognitionData || {}).map(page => Number(page)).filter(Boolean),
          ...pageCache.getRecognizedPages()
        ])).sort((a, b) => a - b)
      : [currentPage];

    const combinedMaterials = [];
    const combinedRawRows = [];

    pageNumbers.forEach((pageNum) => {
      const pageData = pageCache.getPageData(pageNum) || pageRecognitionData[pageNum]?.data || pageRecognitionData[pageNum];
      if (!pageData) return;
      const pagePipeline = getPagePipeline(pageData);
      if (pageNum !== currentPage && (!currentPipeline || !pagePipeline || pagePipeline !== currentPipeline)) return;

      const pageMaterials = Array.isArray(pageData.materials) ? pageData.materials : [];
      const pageRawRows = Array.isArray(pageData.rawLogicalRows) ? pageData.rawLogicalRows : [];
      if (pageMaterials.length > 0) {
        pageMaterials.forEach((material, index) => {
          combinedMaterials.push({
            ...material,
            sourcePage: material.sourcePage || pageNum,
            pipelineNumber: material.pipelineNumber || pageData.pipelineNumber || ''
          });
          combinedRawRows.push(pageRawRows[index] || material.rawLogicalRow || []);
        });
      } else {
        pageRawRows.forEach((row) => combinedRawRows.push(row));
      }
    });

    handleMaterialRowsChange(combinedMaterials, combinedRawRows, currentPage);
  }, [pageRecognitionData, currentPage, cacheUpdateTrigger, pageCache, getCurrentProjectContext]);

  // 🧹 页面切换时触发内存清理
  useEffect(() => {
    if (currentPage > 0) {
      // Cache cleanup can scan many entries. Run it only when the browser is
      // idle so a page flip never competes with this maintenance work.
      const runCleanup = () => {
        if (navigator.scheduling?.isInputPending?.()) {
          cleanupTask = { type: 'timeout', id: setTimeout(runCleanup, 1000) };
          return;
        }
        pageCache.cleanup(currentPage);
        
        // 输出统计信息（仅开发环境）
        if (process.env.NODE_ENV === 'development') {
          const stats = pageCache.getStats();
          console.log(`📊 内存统计 (当前第${currentPage}页):`, stats);
        }
      };
      let cleanupTask;
      if (typeof window.requestIdleCallback === 'function') {
        cleanupTask = {
          type: 'idle',
          id: window.requestIdleCallback(runCleanup, { timeout: 5000 })
        };
      } else {
        cleanupTask = { type: 'timeout', id: setTimeout(runCleanup, 2000) };
      }

      return () => {
        if (cleanupTask?.type === 'idle' && typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(cleanupTask.id);
        } else if (cleanupTask?.id) {
          clearTimeout(cleanupTask.id);
        }
      };
    }
  }, [currentPage, pageCache]);

  // 当前页面的识别数据和状态（使用缓存管理器）
  const { recognitionData, recognitionStatus } = useMemo(() => {
    const pageData = pageCache.getPage(currentPage);
    return {
      recognitionData: pageData.data,
      recognitionStatus: pageData.status
    };
  }, [currentPage, cacheUpdateTrigger, pageCache]);

  const {
    materialBindingRows,
    handleMaterialRowsChange,
  } = useMaterialBinding({
    currentPage,
    pdfFilePath,
    pdfFile,
    pdfFileName,
  });

  const batchUpdateTimerRef = useRef(null);
  const pendingUpdatesRef = useRef({ data: {}, status: {} });

  // 执行批量更新
  const flushBatchUpdates = useCallback(() => {
    const { data, status } = pendingUpdatesRef.current;
    if (Object.keys(data).length || Object.keys(status).length) {
      setPageRecognitionData(prev => {
        const next = { ...prev };
        new Set([...Object.keys(data), ...Object.keys(status)]).forEach(page => {
          next[page] = { status: status[page] || pageCache.getPageStatus(page) };
        });
        return next;
      });
      pendingUpdatesRef.current = { data: {}, status: {} };
      setCacheUpdateTrigger(prev => prev + 1);
    }
  }, [pageCache]);

  // 更新特定页面的识别数据（使用缓存管理器 + 批量更新优化）
  const updatePageRecognitionData = useCallback((pageNum, data, immediate = false) => {
    pageCache.setPageData(pageNum, data);
    // Queue page numbers only, never retain the result payload in React or timers.
    pendingUpdatesRef.current.data[pageNum] = true;
    if (immediate || pageCache.isBatchMode) {
      flushBatchUpdates();
    } else {
      if (batchUpdateTimerRef.current) clearTimeout(batchUpdateTimerRef.current);
      batchUpdateTimerRef.current = setTimeout(() => {
        flushBatchUpdates();
        batchUpdateTimerRef.current = null;
      }, 100);
    }
  }, [pageCache, flushBatchUpdates]);

  // 更新特定页面的识别状态（使用缓存管理器 + 批量更新优化）
  const updatePageRecognitionStatus = useCallback((pageNum, status, immediate = false) => {
    pageCache.setPageStatus(pageNum, status);
    
    if (immediate) {
      // 立即更新
      setPageRecognitionData(prev => ({
        ...prev,
        [pageNum]: {
          ...prev[pageNum],
          status: status
        }
      }));
      setCacheUpdateTrigger(prev => prev + 1);
    } else {
      // 批量更新
      pendingUpdatesRef.current.status[pageNum] = status;
      
      if (batchUpdateTimerRef.current) {
        clearTimeout(batchUpdateTimerRef.current);
      }
      
      batchUpdateTimerRef.current = setTimeout(() => {
        flushBatchUpdates();
        batchUpdateTimerRef.current = null;
      }, 100);
    }
  }, [pageCache, flushBatchUpdates]);

  // 清空所有页面的识别信息
  const handleClearAllRecognitionData = useCallback(() => {
    pageCache.reset();
    setPageRecognitionData({});
    setCacheUpdateTrigger(prev => prev + 1);
  }, [pageCache]);

  // 清空当前页面的识别信息
  const handleClearCurrentRecognitionData = useCallback((pageNum = currentPage) => {
    // 清空缓存中的数据
    pageCache.setPageData(pageNum, null);
    pageCache.setPageStatus(pageNum, 'unrecognized');
    
    // 清空旧状态对象
    setPageRecognitionData(prev => {
      const newData = { ...prev };
      delete newData[pageNum];
      return newData;
    });
    
    setCacheUpdateTrigger(prev => prev + 1);
  }, [currentPage, pageCache]);

  // 处理识别数据变化
  const handleRecognitionDataChange = useCallback((newData) => {
    updatePageRecognitionData(currentPage, newData);
  }, [currentPage, updatePageRecognitionData]);

  const handlePageTextDetectionsChange = useCallback((pageResults = {}) => {
    Object.entries(pageResults || {}).forEach(([page, result]) => {
      const pageNum = Number(page);
      if (!Number.isFinite(pageNum)) return;
      const existing = pageCache.getPageData(pageNum) ||
        pageRecognitionData[pageNum]?.data ||
        pageRecognitionData[pageNum] ||
        {};
      updatePageRecognitionData(pageNum, {
        ...existing,
        ...result,
        pipeClass: result?.pipeClass || result?.pipelineClass || existing?.pipeClass || existing?.pipelineClass || '',
        pipelineClass: result?.pipeClass || result?.pipelineClass || existing?.pipeClass || existing?.pipelineClass || ''
      });
    });
  }, [pageCache, pageRecognitionData, updatePageRecognitionData]);

  // 导出所有已识别页的识别结果
  const {
    handleExportAllRecognition,
  } = useRecognitionExport({
    pageCache,
    XLSX,
  });

  const [progressModalVisible, setProgressModalVisible] = useState(false);
  const [ocrResultsVisible, setOcrResultsVisible] = useState(false);
  const [currentOcrResults, setCurrentOcrResults] = useState([]);
  
  // 氚云上传相关状态
  const [tritiumUploadModalVisible, setTritiumUploadModalVisible] = useState(false);
  // 上传统计信息状态
  const [uploadStats, setUploadStats] = useState({ weldCount: 0, pageCount: 0 });
  const [tritiumUploadForm] = Form.useForm();
  const [h3ProjectOptions, setH3ProjectOptions] = useState([]);
  const [h3ProjectsLoading, setH3ProjectsLoading] = useState(false);
  const [selectedH3ProjectValue, setSelectedH3ProjectValue] = useState('');
  const [manualH3ProjectName, setManualH3ProjectName] = useState('');
  const [h3ProjectSelectorVisible, setH3ProjectSelectorVisible] = useState(false);
  const h3ProjectSelectResolverRef = useRef(null);
  const filteredH3ProjectOptions = useMemo(() => {
    const keyword = manualH3ProjectName.trim().toLowerCase();
    if (!keyword) return h3ProjectOptions;
    return h3ProjectOptions.filter(project => {
      const searchableText = [
        project.name,
        project.label,
        project.value,
        project.status
      ].filter(Boolean).join(' ').toLowerCase();
      return searchableText.includes(keyword);
    });
  }, [h3ProjectOptions, manualH3ProjectName]);
  
  // 强制更新函数
  const forceUpdate = () => setForceUpdateKey(prev => prev + 1);
  
  // OCR相关函数现在由OCR服务处理

  // 性能监控引用
  const performanceRef = useRef({ lastUpdateTime: Date.now() });

  // 支架模板验证函数 - 与单页识别保持一致的宽松验证
  const {
    handleRecognizeSinglePage,
    handleRecognizeAll,
    handleRestartOCRServer,
    handleExportOcrResults,
    handleOcrAssociation,
  } = useOcrWorkflow({
    pdfFile,
    currentTemplate,
    isMixedTemplate,
    isScaffoldTemplate,
    updatePageRecognitionStatus,
    currentPage,
    updatePageRecognitionData,
    setVisualizationPanelVisible,
    ocrContext,
    handleMaterialRowsChange,
    totalPages,
    setCurrentTemplate,
    setTemplateUploaded,
    setMixedTemplateUploaded,
    setScaffoldTemplateUploaded,
    setOcrServerStatus,
    setServiceStatusIfChanged,
    checkWebOcrReady,
    setMineruServerStatus,
    scaffoldTemplateUploaded,
    pdfFileName,
    enableMaterialEncoding,
    setCurrentOcrResults,
    setOcrResultsVisible,
  });

  const { performOCRServiceDiagnosis } = useOcrDiagnosis();

    // 监听可视化识别事件
  useEffect(() => {
    const handleVisualOCRAction = (event) => {
      const { action } = event.detail;

      // 立即显示可视化面板
      setVisualizationPanelVisible(true);

      if (action === 'recognizeSinglePage') {
        // 使用setTimeout确保能获取到最新的模板状态
        setTimeout(async () => {
          console.log('🚀 [单页识别] 用户点击单页识别按钮');
          
          // 执行详细的OCR服务诊断
          const diagnosisResult = await performOCRServiceDiagnosis();
          if (!diagnosisResult.success) {
            console.error('❌ [单页识别] OCR服务诊断失败，停止识别');
            return;
          }
          
          handleRecognizeSinglePage(currentTemplate);
        }, 0);
      } else if (action === 'recognizeAll') {
        setTimeout(async () => {
          try {
            console.log('🚀 [识别全部] 用户点击识别全部页面按钮');
            
            // 执行详细的OCR服务诊断
            const diagnosisResult = await performOCRServiceDiagnosis();
            if (!diagnosisResult.success) {
              console.error('❌ [识别全部] OCR服务诊断失败，停止识别');
              return;
            }
            
            // 🌐 支持Web端：优先使用路径，没有路径时使用文件对象
            let pdfPathOrFile = (typeof pdfFile === 'string' && !pdfFile.startsWith('blob:')) ? pdfFile : window.__lastOpenedPdfPath__;
            if (!pdfPathOrFile && window.__lastOpenedPdfFile__) {
              pdfPathOrFile = window.__lastOpenedPdfFile__;
              console.log('🌐 [Web] 使用文件对象进行识别');
            }
            if (!pdfPathOrFile) {
              console.error('❌ [识别全部] PDF文件路径和文件对象都不可用');
              message.error('无法获取PDF文件，请重新打开PDF文件后再试');
              return;
            }
            if (!currentTemplate) {
              console.error('❌ [识别全部] 模板未导入');
              message.error('请先导入模板配置');
              return;
            }

            // 清空所有页面的识别数据和状态
            pageCache.reset();
            setPageRecognitionData({});

            // 🚀 启用批量识别模式（激进内存管理）
            pageCache.enableBatchMode(1);
            console.log('💡 批量识别优化提示: 已禁用自动翻页，每50页翻页一次，避免内存溢出');

            // 🔍 启动内存监控（静默模式，不弹窗）
            memoryMonitor.setWarningCallback((usage) => {
              console.warn(`⚠️ 内存警告: ${usage.usedMB}MB / ${usage.limitMB}MB - 系统正在自动清理`);
              // 不显示弹窗，避免打断用户操作
            });
            
            memoryMonitor.setCriticalCallback((usage) => {
              console.error(`🚨 内存严重不足: ${usage.usedMB}MB / ${usage.limitMB}MB - 已执行紧急清理`);
              // 不显示弹窗，避免打断用户操作
            });
            
            memoryMonitor.startMonitoring(5000); // 每5秒检查一次（从10秒缩短到5秒）
            memoryMonitor.logSnapshot('批量识别开始');

            // 立即设置第一页为识别中状态
            updatePageRecognitionStatus(1, 'recognizing', true);
            updatePageRecognitionData(1, null, true);

            await ocrContext.startRecognizeAll({
              pdfPath: pdfPathOrFile,
              template: currentTemplate,
              totalPages: totalPages, // 🌐 Web端需要总页数
              onPageStart: (page) => {
                // 页面开始识别时设置状态
                updatePageRecognitionStatus(page, 'recognizing');
                updatePageRecognitionData(page, null);
                
                // 🚀 性能优化：批量识别时完全禁用自动翻页，避免频繁PDF渲染导致内存溢出
                // 用户可以随时手动翻页查看任意页面的识别结果
                if (page === 1) {
                  console.log(`🚀 批量识别已启动，后台识别进行中（不自动翻页）`);
                } else if (page % 100 === 0) {
                  console.log(`📊 批量识别进度: 已完成 ${page} 页`);
                }
              },
              onPageComplete: async (page, data) => {
                // 页面识别完成时立即更新数据和状态
                console.log(`📥 批量识别-第${page}页完成，数据:`, {
                  materials: data.materials?.length || 0,
                  scaffolds: data.scaffolds?.length || 0,
                  detections: data.detections?.length || 0,
                  keys: Object.keys(data)
                });
                updatePageRecognitionData(page, data);
                updatePageRecognitionStatus(page, 'completed');
                setVisualizationPanelVisible(true);

                // 🚀 优化：移除RAF等待，避免大批量识别时的性能瓶颈
                // 每10页触发一次内存清理（自动在缓存管理器中执行）
              },
              onJumpPage: (page) => {
                // 页面识别完成后可能需要跳转（但已在onPageStart中跳转）
                // setCurrentPage(page); // 注释掉避免重复跳转
              },
              onStopped: (page) => {
                // 识别停止时的处理
                pageCache.disableBatchMode();
                memoryMonitor.stopMonitoring();
                memoryMonitor.logSnapshot('识别已停止');
                flushBatchUpdates(); // 立即刷新待处理的更新
              },
              onCompleted: () => {
                // 识别完成时的处理
                pageCache.disableBatchMode();
                memoryMonitor.stopMonitoring();
                memoryMonitor.logSnapshot('识别完成');
                flushBatchUpdates(); // 立即刷新待处理的更新
                
                const stats = pageCache.getStats();
                message.success(`全部识别完成！共识别 ${stats.totalRecognized} 页`);
                console.log(`✅ 识别完成统计:`, stats);
              }
            });
          } catch (e) {
            // startRecognizeAll may reject without calling onStopped/onCompleted.
            // Leaving the 5-second memory monitor alive made its emergency
            // cleanup repeat forever after an interrupted recognition task.
            pageCache.disableBatchMode();
            memoryMonitor.stopMonitoring();
            flushBatchUpdates();
            console.error('全部识别失败:', e);
            message.error(`全部识别失败: ${e.message}`);
          }
        }, 0);
      } else if (action === 'stopRecognize') {
        setTimeout(() => {
          if (ocrContext.currentOcrProcess) {
            ocrContext.handleStopOCR().then(() => {
              // 将当前页状态从"识别中"改为"未识别"（如果还在识别中）
              const currentPageData = pageRecognitionData[currentPage];
              if (currentPageData && currentPageData.status === 'recognizing') {
                updatePageRecognitionStatus(currentPage, 'unrecognized');
                updatePageRecognitionData(currentPage, null);
              }
            }).catch((e) => {
              message.error('停止识别失败');
            });
          } else {
            message.warning('没有正在运行的识别任务');
          }
        }, 0);
      } else if (action === 'exportRecognition') {
        setTimeout(() => {
          handleExportAllRecognition();
        }, 0);
      }
    };

    window.addEventListener('visual-ocr-action', handleVisualOCRAction);

    return () => {
      window.removeEventListener('visual-ocr-action', handleVisualOCRAction);
    };
  }, [handleRecognizeSinglePage, handleRecognizeAll, currentTemplate, handleExportAllRecognition, performOCRServiceDiagnosis]);

  // 监听批量OCR事件（使用新的OCR服务）
  useEffect(() => {
    const handleBatchOCREvent = async (event) => {
      try {
        const engine = event.detail?.engine || 'paddleocr';
        console.log(`🚀 [开始识别] 用户点击开始识别按钮，引擎: ${engine}`);

        // 执行详细的OCR服务诊断
        const diagnosisResult = await performOCRServiceDiagnosis(engine);
        if (!diagnosisResult.success) {
          console.error(`❌ [开始识别] ${engine} 服务诊断失败，停止识别`);
          return;
        }

        // 检查是否已导入模板
        const template = event.detail?.template || currentTemplate;
        if (!template) {
          console.error('❌ [开始识别] 模板未导入');
          message.error('请先导入模板配置后再进行批量识别');
          return;
        }

        if (!template.materialArea) {
          message.warning('识别模板缺少材料表区域，请先绘制材料表区域');
          return;
        }

        // 使用当前已加载的PDF文件而不是事件中的file参数
        if (!pdfFile) {
          console.error('❌ [开始识别] PDF文件未加载');
          message.error('请先打开PDF文件');
          return;
        }

        // 检查文件路径或文件对象是否可用（用于OCR功能）
        // 🌐 Web模式：支持通过 window.__lastOpenedPdfFile__ 上传文件对象
        // 当前 state 中的 File/Blob 是网页端 MinerU 上传的有效来源。
        // 刷新、恢复草稿或切换打开方式时，全局引用可能尚未恢复；不能因此
        // 把已经打开的 PDF 误判为“没有文件路径”。
        const hasCurrentPdfFile = pdfFile instanceof File || pdfFile instanceof Blob;
        const hasFilePath = window.__lastOpenedPdfPath__ || 
                           window.__lastOpenedPdfFile__ ||  // Web模式：文件对象
                           hasCurrentPdfFile ||
                           (typeof pdfFile === 'string' && !pdfFile.startsWith('blob:'));
        
        if (!hasFilePath) {
          Modal.warning({
            title: 'OCR功能需要文件路径',
            content: (
              <div>
                <p>当前PDF文件是通过网页文件选择器加载的，OCR功能需要访问实际的文件路径。</p>
                <p>请使用以下方式重新打开PDF文件：</p>
                <ul>
                  <li>使用"文件"菜单中的"打开PDF"</li>
                  <li>使用快捷键 Ctrl+O</li>
                </ul>
              </div>
            ),
            okText: '我知道了'
          });
          return;
        }
        
        // 显示进度弹窗并调用OCR服务
        setProgressModalVisible(true);
        
        // 使用OCR Context中的批量OCR处理函数
        await handleBatchOCR({
          pdfFile: pdfFile,
          template,
          pdfFileName: pdfFileName,
          enableMaterialEncoding: enableMaterialEncoding,
          annotations: annotations,
          engine,
          pages: event.detail?.pages || null  // MinerU 页码选择：null=全部, {type:'range',start,end} 或 {type:'custom',pages:[...]}
        });
      } catch (error) {
        console.error('批量OCR失败:', error);
        message.error(`批量识别失败: ${error.message}`);
      } finally {
        setProgressModalVisible(false);
      }
    };

    window.addEventListener('start-batch-ocr', handleBatchOCREvent);

    return () => {
      window.removeEventListener('start-batch-ocr', handleBatchOCREvent);
    };
  }, [currentTemplate, pdfFileName, pdfFile, handleBatchOCR, enableMaterialEncoding, annotations, performOCRServiceDiagnosis]);

  // 监听批量OCR完成事件
  useEffect(() => {
    const handleOcrBatchCompleted = (event) => {
      const { success, fileName, totalRows, error } = event.detail;

      // 自动关闭进度弹窗
      setProgressModalVisible(false);

      if (success) {
      } else {
        console.error('❌ 批量OCR完成但有错误:', error);
      }
    };

    window.addEventListener('ocr-batch-completed', handleOcrBatchCompleted);
    
    return () => {
      window.removeEventListener('ocr-batch-completed', handleOcrBatchCompleted);
    };
  }, []);

  // 导出函数现在使用ocrDataUtils
  useEffect(() => {
    const handleMaterialBatchCompleted = (event) => {
      const { success, mode, pageResults, startPage, endPage, totalRows, fileName } = event.detail || {};
      if (!success || mode !== 'material' || !pageResults || typeof pageResults !== 'object') {
        return;
      }

      const recognizedPages = Object.keys(pageResults).map(page => Number(page)).filter(Boolean);
      const recognitionResults = Object.entries(pageResults).map(([page, pageData]) => ({
        page: Number(page),
        pipelineNumber: pageData?.pipelineNumber || '',
        pipeClass: pageData?.pipeClass || pageData?.pipelineClass || '',
        drawingNumber: pageData?.drawingNumber || '',
        pageNumber: pageData?.pageNumber || '',
        materials: Array.isArray(pageData?.materials) ? pageData.materials : [],
        rawLogicalRows: Array.isArray(pageData?.rawLogicalRows) ? pageData.rawLogicalRows : []
      }));
      logAuditEvent('material_table_recognize', {
        pdfFileName: fileName || pdfFileName,
        count: totalRows || recognizedPages.length || 1,
        pages: recognizedPages.length > 0
          ? recognizedPages
          : (startPage && endPage ? Array.from({ length: endPage - startPage + 1 }, (_, index) => startPage + index) : []),
        recognizedRows: totalRows || 0,
        recognitionResults
      });

      Object.entries(pageResults).forEach(([pageNumStr, pageData]) => {
        const pageNum = Number(pageNumStr);
        if (!pageNum || !pageData) return;

        const existing = pageCache.getPageData(pageNum) ||
          pageRecognitionData[pageNum]?.data ||
          pageRecognitionData[pageNum] ||
          {};
        updatePageRecognitionData(pageNum, {
          ...existing,
          ...pageData,
          pipelineNumber: pageData.pipelineNumber || existing.pipelineNumber || '',
          pipeClass: pageData.pipeClass || pageData.pipelineClass || existing.pipeClass || existing.pipelineClass || '',
          pipelineClass: pageData.pipeClass || pageData.pipelineClass || existing.pipeClass || existing.pipelineClass || '',
          pageNumber: pageData.pageNumber || existing.pageNumber || ''
        }, true);
        updatePageRecognitionStatus(pageNum, 'completed', true);

        if (pageNum === currentPage) {
          const materials = Array.isArray(pageData.materials) ? pageData.materials : [];
          handleMaterialRowsChange(materials, pageData.rawLogicalRows || [], pageNum);
        }
      });
    };

    window.addEventListener('ocr-batch-completed', handleMaterialBatchCompleted);
    return () => window.removeEventListener('ocr-batch-completed', handleMaterialBatchCompleted);
  }, [
    currentPage,
    handleMaterialRowsChange,
    logAuditEvent,
    pageCache,
    pageRecognitionData,
    pdfFileName,
    updatePageRecognitionData,
    updatePageRecognitionStatus
  ]);

  // OCR进度监听现在由OCRProvider处理

  // 创建标注相关的命令助手函数
  const createAnnotationCommand = useCallback((description, executeAction, undoAction) => {
    return {
      description,
      execute: executeAction,
      undo: undoAction
    };
  }, []);

  // 从标注文本中提取序号
  const extractNumberFromAnnotation = useCallback((annotation) => {
    if (!annotation.text) return null;
    const match = annotation.text.match(/(\d+)/);
    return match ? parseInt(match[1]) : null;
  }, []);

  // 更新规则的当前序号到正确的值
  const updateRuleCurrentNumber = useCallback((ruleId, latestAnnotations = annotations) => {
    if (!ruleId) return;
    
    // 找到使用该规则的所有标注
    const ruleAnnotations = latestAnnotations.filter(ann => ann.ruleId === ruleId);
    
    if (ruleAnnotations.length === 0) {
      // 如果没有使用该规则的标注，重置到起始序号（可以是null/undefined）
      const rule = annotationRules.find(r => r.id === ruleId);
      if (rule) {
        const updatedRule = {
          ...rule,
          currentNumber: rule.startNumber ?? null  // 保持null、undefined或具体的值
        };
        const updatedRules = annotationRules.map(r => 
          r.id === ruleId ? updatedRule : r
        );
        setAnnotationRules(updatedRules);
        
        if (activeAnnotationRule?.id === ruleId) {
          setActiveAnnotationRule(updatedRule);
        }
      }
    } else {
      // 找到最大的序号，下一个序号应该是最大序号+递增值
      const maxNumber = Math.max(...ruleAnnotations
        .map(ann => extractNumberFromAnnotation(ann))
        .filter(num => num !== null)
      );
      
      const rule = annotationRules.find(r => r.id === ruleId);
      if (rule && !isNaN(maxNumber)) {
        const increment = rule.increment !== undefined ? rule.increment : 1;
        const updatedRule = {
          ...rule,
          currentNumber: maxNumber + increment
        };
        const updatedRules = annotationRules.map(r => 
          r.id === ruleId ? updatedRule : r
        );
        setAnnotationRules(updatedRules);
        
        if (activeAnnotationRule?.id === ruleId) {
          setActiveAnnotationRule(updatedRule);
        }
      }
    }
  }, [annotations, annotationRules, activeAnnotationRule, extractNumberFromAnnotation]);

  // 加载保存的规则
  useEffect(() => {
    const savedRules = localStorage.getItem('annotationRules');
    const savedActiveRule = localStorage.getItem('activeAnnotationRule');
    
    if (savedRules) {
      try {
        const rules = JSON.parse(savedRules);
        setAnnotationRules(rules);
        
        if (savedActiveRule) {
          const activeRule = JSON.parse(savedActiveRule);
          const foundRule = rules.find(r => r.id === activeRule.id);
          if (foundRule) {
            setActiveAnnotationRule(foundRule);
          }
        }
      } catch (error) {
        console.error('加载规则失败:', error);
      }
    }
  }, [setAnnotations]);

  // 保存规则到本地存储
  useEffect(() => {
    if (annotationRules.length > 0) {
      localStorage.setItem('annotationRules', JSON.stringify(annotationRules));
    }
  }, [annotationRules]);

  // 保存激活规则到本地存储
  useEffect(() => {
    if (activeAnnotationRule) {
      localStorage.setItem('activeAnnotationRule', JSON.stringify(activeAnnotationRule));
    }
  }, [activeAnnotationRule]);

  useEffect(() => {
    localStorage.setItem('continuousRuleNumberingEnabled', String(continuousRuleNumberingEnabled));
  }, [continuousRuleNumberingEnabled]);

  useEffect(() => {
    localStorage.setItem('continuousRuleNumber', String(continuousRuleNumber));
  }, [continuousRuleNumber]);

  const handleContinuousRuleNumberingChange = useCallback((enabled) => {
    setContinuousRuleNumberingEnabled(enabled);
    if (enabled && activeAnnotationRule) {
      const ruleNumber = activeAnnotationRule.currentNumber !== undefined
        && activeAnnotationRule.currentNumber !== null
        ? activeAnnotationRule.currentNumber
        : activeAnnotationRule.startNumber;
      if (ruleNumber !== undefined && ruleNumber !== null && ruleNumber !== '') {
        setContinuousRuleNumber(Number(ruleNumber));
      }
    }
  }, [activeAnnotationRule]);

  // 处理支架一键标注
  const {
    handleAddScaffoldAnnotation,
    handleBatchAddScaffoldAnnotations,
  } = useScaffoldAnnotations({
    draftPersistence,
    documentState,
    pageCache,
    annotations,
    annotationFontSize,
    annotationFrameSize,
    createAnnotationCommand,
    setAnnotations,
    undoRedoSystem,
    materialBindingRows,
  });

  const handleBatchAddAnnotations = useCallback((newAnnotations, updatedRule) => {
    if (!newAnnotations || newAnnotations.length === 0) return;
    markAnnotationDraftDirty();

    const isManualInsertedAnnotation = annotation => !!(
      annotation?.weldData?.isManualInserted ||
      annotation?.weldData?.manualInsertId ||
      annotation?.isManualInserted ||
      annotation?.manualInsertId
    );
    
    // 补点虽然通过多页批量界面生成，但业务来源仍是人工新增。
    const incomingAnnotations = newAnnotations.map(ann => ({
      ...ann,
      frameSize: ann.frameSize ?? (annotationFrameSize || 56.7),
      origin: isManualInsertedAnnotation(ann) ? 'manual' : 'auto',
      qualityCorrection: isManualInsertedAnnotation(ann),
      qualityModified: ann.qualityModified === true,
      isBatchGenerated: true // 标记为批量生成
    }));
    const replacementPlan = buildAnnotationReplacementPlan(annotations, incomingAnnotations);
    const {
      batchRunIds,
      replacedAnnotations,
      shouldReplace
    } = replacementPlan;
    const getStableWeldKey = annotation => {
      const stableKey = annotation?.weldData?.stableKey;
      if (stableKey) return `${annotation.page || 1}__${stableKey}`;
      const pathId = annotation?.weldData?.pathId;
      if (pathId !== undefined && pathId !== null) {
        return `${annotation.page || 1}__path:${pathId}`;
      }
      return '';
    };
    const existingByWeldKey = new Map(
      replacedAnnotations
        .map(annotation => [getStableWeldKey(annotation), annotation])
        .filter(([key]) => !!key)
    );
    const existingByAnnotationId = new Map(
      replacedAnnotations
        .filter(annotation => annotation?.id)
        .map(annotation => [annotation.id, annotation])
    );
    const findExistingAnnotation = incoming => {
      const sourceAnnotationId = incoming?.weldData?.sourceAnnotationId;
      if (sourceAnnotationId && existingByAnnotationId.has(sourceAnnotationId)) {
        return existingByAnnotationId.get(sourceAnnotationId);
      }
      return existingByWeldKey.get(getStableWeldKey(incoming));
    };
    const renumberedExistingAnnotations = incomingAnnotations.filter(incoming => {
      const existing = findExistingAnnotation(incoming);
      return existing && String(existing.text ?? '') !== String(incoming.text ?? '');
    });
    const markedAnnotations = incomingAnnotations.map(incoming => {
      // Prefer the exact source annotation id. Stable weld keys are only a
      // fallback for older generated files; matching by id guarantees that a
      // numbering shift cannot move a circle/leader or replace its content.
      const existing = findExistingAnnotation(incoming);
      if (!existing) return incoming;
      const isRenumbered = String(existing.text ?? '') !== String(incoming.text ?? '');
      // 顺序修正只更新编号和编号元数据；已有标注的位置、引线、内容和样式全部保留。
      return {
        ...incoming,
        ...existing,
        id: existing.id,
        text: incoming.text,
        weldData: {
          ...(existing.weldData || {}),
          ...(incoming.weldData || {})
        },
        batchRunId: incoming.batchRunId,
        pipelineNumber: incoming.pipelineNumber || existing.pipelineNumber,
        // 修复旧版本曾把补点标成 auto 的数据；来源以当前焊点元数据为准。
        origin: isManualInsertedAnnotation(incoming) ? 'manual' : (existing.origin || 'auto'),
        // Existing welds whose numbers moved are modifications, not newly
        // generated annotations. This also feeds the quality statistics.
        qualityModified: existing.qualityModified === true || isRenumbered,
        isBatchGenerated: true,
        isUploaded: false
      };
    });
    const isReplacingBatchRun = replacedAnnotations.length > 0;
    const newlyAddedAnnotations = markedAnnotations.filter(annotation => {
      return !findExistingAnnotation(annotation);
    });
    const manualAddedAnnotations = newlyAddedAnnotations.filter(isManualInsertedAnnotation);
    const autoAddedAnnotations = newlyAddedAnnotations.filter(annotation => !isManualInsertedAnnotation(annotation));
    
    // 更新统计数据
    setWeldStats(prev => ({
      ...prev,
      batchAdded: prev.batchAdded + autoAddedAnnotations.length,
      manuallyAdded: prev.manuallyAdded + manualAddedAnnotations.length,
      modified: prev.modified + renumberedExistingAnnotations.length
    }));
    
    // 获取更新前的规则状态（用于撤销）
    // 注意：这里直接使用 annotationRules 可能会导致闭包问题，但由于 handleBatchAddAnnotations 
    // 依赖了 annotationRules，每次规则变化都会重新创建函数，所以获取到的是最新的
    const prevRule = updatedRule ? annotationRules.find(r => r.id === updatedRule.id) : null;
    
    // 创建撤销命令
    const command = createAnnotationCommand(
      `${isReplacingBatchRun ? '更新' : '批量添加'}标注: ${markedAnnotations.length}个`,
      () => {
        setAnnotations(prev => {
          if (replacedAnnotations.length === 0) {
            return [...prev, ...markedAnnotations];
          }
          return [
            ...prev.filter(annotation => !shouldReplace(annotation)),
            ...markedAnnotations
          ];
        });
        
        // 更新规则状态
        if (updatedRule) {
          setAnnotationRules(prevRules => prevRules.map(r => r.id === updatedRule.id ? updatedRule : r));
          // 如果当前激活的规则是被更新的规则，也更新激活规则状态
          setActiveAnnotationRule(current => current?.id === updatedRule.id ? updatedRule : current);
        }
      },
      () => {
        const ids = new Set(markedAnnotations.map(annotation => annotation.id));
        setAnnotations(prev => {
          const withoutNewBatch = prev.filter(annotation => !ids.has(annotation.id));
          return [...withoutNewBatch, ...replacedAnnotations];
        });
        
        // 恢复规则状态
        if (prevRule) {
          setAnnotationRules(prevRules => prevRules.map(r => r.id === prevRule.id ? prevRule : r));
          setActiveAnnotationRule(current => current?.id === prevRule.id ? prevRule : current);
        }
      }
    );
    
    undoRedoSystem.executeCommand(command);
    if (autoAddedAnnotations.length > 0) {
      const pages = Array.from(new Set(
        autoAddedAnnotations.map(annotation => annotation.page || currentPage).filter(Boolean)
      ));
      logAuditEvent('weld_add_auto', {
        count: autoAddedAnnotations.length,
        pages,
        autoPages: pages.length || 1,
        batchRunIds: Array.from(batchRunIds)
      });
    }

    // 后台的手动新增页数按单页事件统计，因此按页拆分补点事件。
    const manualAddsByPage = manualAddedAnnotations.reduce((groups, annotation) => {
      const page = Number(annotation.page || currentPage) || currentPage;
      if (!groups.has(page)) groups.set(page, []);
      groups.get(page).push(annotation);
      return groups;
    }, new Map());
    manualAddsByPage.forEach((pageAnnotations, page) => {
      logAuditEvent('weld_add_manual', {
        count: pageAnnotations.length,
        page,
        pages: [page],
        manualPages: 1,
        source: 'multi_page_manual_insert',
        batchRunIds: Array.from(new Set(pageAnnotations.map(item => item.batchRunId).filter(Boolean))),
        recoveredSourceCount: incomingAnnotations.filter(item => item?.weldData?.sourceAnnotationId).length,
        renumberedExistingCount: renumberedExistingAnnotations.length,
        renumberedPages: Array.from(new Set(
          renumberedExistingAnnotations.map(item => item.page).filter(Boolean)
        )),
        generatedFrameSizes: Array.from(new Set(
          pageAnnotations.map(item => Number(item.frameSize)).filter(Number.isFinite)
        ))
      });
    });

    if (renumberedExistingAnnotations.length > 0) {
      const modifiedPages = Array.from(new Set(
        renumberedExistingAnnotations.map(annotation => annotation.page).filter(Boolean)
      ));
      logAuditEvent('weld_edit', {
        count: renumberedExistingAnnotations.length,
        pages: modifiedPages,
        changedFields: ['text', 'weldData.weldNumber'],
        editCategory: 'content',
        source: 'weld_adjustment_renumber',
        originCounts: buildOriginCounts(
          renumberedExistingAnnotations.map(incoming => findExistingAnnotation(incoming)).filter(Boolean)
        )
      });
    }

    // 已打开文件的焊点调整只记录本次新补的标注，避免旧标注把诊断日志淹没。
    const layoutLogAnnotations = isReplacingBatchRun ? newlyAddedAnnotations : markedAnnotations;
    if (layoutLogAnnotations.some(annotation => annotation.layoutDiagnostics)) {
      saveAutomaticLayoutLog(pdfFileName || 'unknown.pdf', layoutLogAnnotations).catch((error) => {
        console.error('自动落图诊断日志保存失败:', error);
      });
    }
    
    if (isReplacingBatchRun) {
      message.success(`已新增 ${manualAddedAnnotations.length} 个焊点，修改 ${renumberedExistingAnnotations.length} 个原有编号`);
    } else {
      message.success(`已生成 ${markedAnnotations.length} 个标注${updatedRule ? '，并更新规则序号' : ''}`);
    }
  }, [createAnnotationCommand, undoRedoSystem, annotationRules, annotationFrameSize, logAuditEvent, currentPage, pdfFileName, annotations]);

  // 撤销功能
  const handleUndo = useCallback(() => {
    markAnnotationDraftDirty();
    undoRedoSystem.undo();
  }, [undoRedoSystem]);

  // 第一个快捷键处理函数已移除，避免与第二个函数冲突



  const requestH3yunProxy = useCallback(async (requestData) => {
    if (window.electronAPI && window.electronAPI.tritiumUpload) {
      return await window.electronAPI.tritiumUpload(requestData);
    }

    const response = await fetch('/api/proxy/h3yun', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestData)
    });
    const contentType = response.headers.get('content-type') || '';
    const result = contentType.includes('application/json')
      ? await response.json()
      : { success: false, error: await response.text() };
    if (!response.ok || result.success === false) {
      throw new Error(result.error || result.message || `氚云请求失败: ${response.status}`);
    }
    return result;
  }, []);

  const getSelectedH3Project = useCallback(() => {
    return h3ProjectOptions.find(project => project.value === selectedH3ProjectValue) || null;
  }, [h3ProjectOptions, selectedH3ProjectValue]);

  const loadH3ProjectOptions = useCallback(async () => {
    setH3ProjectsLoading(true);
    try {
      const result = await requestH3yunProxy({
        url: 'https://www.h3yun.com/OpenApi/Invoke',
        body: {
          ActionName: 'LoadBizObjects',
          SchemaCode: 'D000886XMXX01',
          Filter: JSON.stringify({
            FromRowNum: 0,
            RequireCount: false,
            ReturnItems: [],
            SortByCollection: [],
            ToRowNum: 500,
            Matcher: { Type: 'And', Matchers: [] }
          })
        }
      });
      const rows = result?.data?.ReturnData?.BizObjectArray
        || result?.ReturnData?.BizObjectArray
        || result?.BizObjectArray
        || [];
      const options = rows
        .map((row, index) => {
          const name = String(row.F0000032 || '').trim();
          const status = String(row.F0000039 || '').trim();
          if (!name || status === '已结束') return null;
          return {
            label: name,
            value: row.ObjectId || row.BizObjectId || `${name}-${index}`,
            name,
            status,
            raw: row
          };
        })
        .filter(Boolean);
      setH3ProjectOptions(options);
      if (selectedH3ProjectValue && !options.some(project => project.value === selectedH3ProjectValue)) {
        setSelectedH3ProjectValue('');
      }
    } catch (error) {
      console.error('加载氚云项目基础库失败:', error);
      message.warning(`加载氚云项目失败: ${error.message}`);
    } finally {
      setH3ProjectsLoading(false);
    }
  }, [requestH3yunProxy, selectedH3ProjectValue]);

  const requestH3ProjectSelection = useCallback(async () => {
    const selectedProject = getSelectedH3Project();
    if (selectedProject) {
      return selectedProject;
    }
    setH3ProjectSelectorVisible(true);
    if (h3ProjectOptions.length === 0 && !h3ProjectsLoading) {
      loadH3ProjectOptions();
    }
    return new Promise(resolve => {
      h3ProjectSelectResolverRef.current = resolve;
    });
  }, [getSelectedH3Project, h3ProjectOptions.length, h3ProjectsLoading, loadH3ProjectOptions]);

  const handleConfirmH3ProjectSelection = useCallback(() => {
    const selectedProject = getSelectedH3Project();
    const manualName = manualH3ProjectName.trim();
    const project = selectedProject || (manualName ? {
      label: manualName,
      value: `manual:${manualName}`,
      name: manualName,
      status: '手动输入',
      manual: true
    } : null);
    if (!project) {
      message.warning('请先选择或输入氚云项目');
      return;
    }
    selectedH3ProjectRef.current = project;
    window.__selectedH3Project__ = project;
    auditLogService.log('project_select', {
      projectId: project.value || '',
      projectName: project.name || project.label || '',
      projectManual: Boolean(project.manual),
      count: 1
    });
    setH3ProjectSelectorVisible(false);
    h3ProjectSelectResolverRef.current?.(project);
    h3ProjectSelectResolverRef.current = null;
  }, [getSelectedH3Project, manualH3ProjectName]);

  const handleCancelH3ProjectSelection = useCallback(() => {
    setH3ProjectSelectorVisible(false);
    h3ProjectSelectResolverRef.current?.(null);
    h3ProjectSelectResolverRef.current = null;
  }, []);

  const {
    handleFileSelect,
    handleOpenPDFClick,
    handleRestoreAnnotationDraft,
    handleOpenDraftRecovery,
    handleCloseDraftRecovery,
  } = usePdfDocumentOpening({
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
  });

  const {
    dragHintMode,
    handleDragOver,
    handleDrop,
    handleDragEnter,
    handleDragLeave,
  } = usePdfFileDrop({
    requestH3ProjectSelection,
    handleFileSelect,
    pdfFile,
  });

  const handlePageChange = (page) => {
    setCurrentPage(page);
    
    // 🎯 立即刷新待处理的批量更新（如果有的话）
    // 这样用户翻到某页时，如果该页刚识别完成，可以立即看到结果
    if (batchUpdateTimerRef.current) {
      clearTimeout(batchUpdateTimerRef.current);
      batchUpdateTimerRef.current = null;
      flushBatchUpdates();
    }
    
    // currentPage itself already refreshes every page-scoped consumer. An
    // additional cache version bump rebuilt the whole application tree during
    // every turn and competed with PDF.js while it was drawing the new Canvas.
    // Recognition updates still advance cacheUpdateTrigger at their source.
    
    // 输出当前页的识别状态（调试用）
    if (process.env.NODE_ENV === 'development') {
      const pageData = pageCache.getPage(page);
      console.log(`📖 翻页到第${page}页, 识别状态: ${pageData.status}, 有数据: ${!!pageData.data}`);
    }
  };

  const handleScaleChange = (newScale) => {
    setScale(newScale);
  };

  const handleCanvasPerformanceModeChange = useCallback((mode) => {
    const normalizedMode = normalizeCanvasPerformanceMode(mode);
    setCanvasPerformanceMode(normalizedMode);
    try {
      localStorage.setItem(CANVAS_PERFORMANCE_STORAGE_KEY, normalizedMode);
    } catch (error) {
      console.warn('保存Canvas性能档位失败:', error);
    }
    message.success('Canvas性能档位已更新');
  }, []);

  const handlePageRenderingModeChange = useCallback((mode) => {
    const normalizedMode = normalizePageRenderingMode(mode);
    setPageRenderingMode(normalizedMode);
    try {
      localStorage.setItem(PAGE_RENDERING_STORAGE_KEY, normalizedMode);
    } catch (error) {
      console.warn('保存页面渲染方式失败:', error);
    }
    message.success(normalizedMode === 'canvas'
      ? '已切换本地Canvas，可在旁边选择清晰度档位'
      : '已切换服务端图片');
  }, []);

  const handleSearch = (text, results) => {
    setSearchText(text);
    setSearchResults(results);
    setCurrentSearchIndex(results.length > 0 ? 0 : -1);
  };

  const handleSearchNext = () => {
    if (searchResults.length > 0) {
      const nextIndex = (currentSearchIndex + 1) % searchResults.length;
      setCurrentSearchIndex(nextIndex);
      setCurrentPage(searchResults[nextIndex].page);
    }
  };

  const handleSearchPrev = () => {
    if (searchResults.length > 0) {
      const prevIndex = currentSearchIndex > 0 ? currentSearchIndex - 1 : searchResults.length - 1;
      setCurrentSearchIndex(prevIndex);
      setCurrentPage(searchResults[prevIndex].page);
    }
  };

  // 标注功能处理函数
  const handleToggleAnnotationMode = () => {
    // 互斥逻辑：进入标注模式时，关闭其他模式
    if (!annotationMode) {
      setPipeSegmentMode(false);
      setAreaDeleteMode(false);
    }
    setAnnotationMode(!annotationMode);
  };

  const [areaDeleteMode, setAreaDeleteMode] = useState(false);
  const [areaDeleteType, setAreaDeleteType] = useState('all'); // 'all' | 'text-only'
  
  // 氚云上传弹窗状态
  const [h3yunUploadVisible, setH3yunUploadVisible] = useState(false);

  // 处理氚云上传
  const handleH3yunUpload = useCallback(() => {
    setH3yunUploadVisible(true);
  }, []);

  const handleToggleAreaDeleteMode = (type = null) => {
    // 如果没有指定类型，使用当前类型或默认为 'all'
    const targetType = type || areaDeleteType || 'all';
    
    // 如果已经处于该模式且类型相同，则关闭
    if (areaDeleteMode && areaDeleteType === targetType) {
      setAreaDeleteMode(false);
      return;
    }
    
    // 互斥逻辑：进入区域删除模式时，关闭标注模式
    if (!areaDeleteMode) {
      setAnnotationMode(false);
      setPipeSegmentMode(false);
    }
    
    setAreaDeleteMode(true);
    setAreaDeleteType(targetType);
  };

  // 批量删除标注的回调
  const {
    newlyAddedAnnotations,
    setNewlyAddedAnnotations,
    handleAnnotationAdd,
    handleAnnotationMoveCommit,
    handleAnnotationUpdate,
    handleBatchAnnotationUpdates,
    handleApplyWeldAdjustment,
    handleAnnotationDelete,
    handleClearAllAnnotations,
    handleAreaDelete,
  } = useAnnotationEditing({
    annotations,
    createAnnotationCommand,
    setAnnotations,
    setWeldStats,
    undoRedoSystem,
    annotationMode,
    latestAutoBatchAnnotationRef,
    annotationColor,
    annotationFrameSize,
    markAnnotationDraftDirty,
    logAuditEvent,
    currentPage,
    annotationPageIndexRef,
    annotationsRef,
    updateRuleCurrentNumber,
    discardLatestAnnotationDraft,
    annotationRules,
    activeAnnotationRule,
    setAnnotationRules,
    setActiveAnnotationRule,
    areaDeleteType,
  });

  const handleRedo = useCallback(() => {
    markAnnotationDraftDirty();
    undoRedoSystem.redo();
  }, [undoRedoSystem]);

  const handlePrint = () => {
    // TODO: 实现打印功能
    window.print();
  };

  // 快速保存到原文件
  const {
    handleQuickSave,
    handleAutoSaveToOriginalFile,
    handleExportPDF,
  } = usePdfSaveExport({
    documentState,
    draftPersistence,
    annotations,
    MAX_RESIDENT_PDF_BUFFER_BYTES,
    logLayoutQualityFinalization,
    logAnnotationSnapshot,
    annotationFrameSize,
  });

  const handleWeldingAnnotate = () => {
    if (!activeAnnotationRule) {
      console.log('没有激活的标注规则');
      return;
    }

    // 激活标注模式（现在固定为文字标注）
    setAnnotationMode(true);
    
    console.log('焊口标注模式已激活，当前编号:', generateRulePreview(activeAnnotationRule));
  };

  // 生成规则预览文本
  const formatAnnotationRuleNumber = (value, zeroPadCount = 0) => {
    const text = String(value);
    const parsed = Number.parseInt(zeroPadCount, 10);
    const zeros = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 8) : 0;
    return zeros > 0 ? text.padStart(zeros + 1, '0') : text;
  };

  const generateRulePreview = (rule, options = {}) => {
    if (!rule) return '';
    // 如果startNumber和currentNumber都是undefined或null，则不显示数字
    const currentNum = rule.currentNumber !== undefined && rule.currentNumber !== null 
      ? rule.currentNumber 
      : rule.startNumber;
    // 检查是否为 null、undefined 或者不是有效数字
    if (currentNum === undefined || currentNum === null || currentNum === '') {
      return `${rule.prefix || ''}${rule.suffix || ''}`;
    }
    return `${rule.prefix || ''}${formatAnnotationRuleNumber(currentNum, options.zeroPadCount)}${rule.suffix || ''}`;
  };

  const splitRulePreviewForSplitCircle = (rule) => {
    if (!rule) return { topText: '', bottomText: '' };
    const jointTypeText = String(rule.jointTypeText || '').trim();
    const topText = '';
    const currentNum = rule.currentNumber !== undefined && rule.currentNumber !== null
      ? rule.currentNumber
      : rule.startNumber;
    if (currentNum === undefined || currentNum === null || currentNum === '') {
      return { topText, bottomText: `${rule.prefix || ''}${rule.suffix || ''}`, jointTypeText };
    }
    return {
      topText,
      bottomText: `${rule.prefix || ''}${String(currentNum)}${rule.suffix || ''}`,
      jointTypeText
    };
  };

  // 处理标注添加（包含规则应用）
  const handleAnnotationAddWithRule = (annotation) => {
    if (activeAnnotationRule && annotation.type === 'text') {
      const effectiveRule = continuousRuleNumberingEnabled
        ? { ...activeAnnotationRule, currentNumber: continuousRuleNumber }
        : activeAnnotationRule;
      // 应用当前规则生成文字
      const ruleText = generateRulePreview(effectiveRule, {
        zeroPadCount: annotation.borderShape === 'pipe-tag' ? annotationPipeTagZeroPadCount : 0
      });
      const splitRuleText = splitRulePreviewForSplitCircle(effectiveRule);
      const isSplitCircle = annotation.borderShape === 'split-circle';
      const annotationWithRule = {
        ...annotation,
        text: isSplitCircle ? splitRuleText.bottomText : ruleText,
        topText: isSplitCircle ? splitRuleText.topText : (annotation.topText || ''),
        jointTypeText: isSplitCircle ? (splitRuleText.jointTypeText || annotation.jointTypeText || '') : '',
        ruleTopText: '',
        ruleId: activeAnnotationRule.id,
        ruleName: activeAnnotationRule.name,
        remark: activeAnnotationRule.remark || '', // 直接使用规则备注作为标注备注
        ruleRemark: activeAnnotationRule.remark || '', // 保持兼容性
        attributes: activeAnnotationRule.attributes || {}, // 保存规则属性
        ruleAttributes: activeAnnotationRule.attributes || {} // 保持兼容性
      };
      
      // 创建新标注
      const latestAutoBatchAnnotation = latestAutoBatchAnnotationRef.current;
      const newAnnotation = normalizeTextRectangleAnnotation({
        ...annotationWithRule,
        // 如果标注已经有ID，保持原ID；否则生成新ID
        id: annotation.id || `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        timestamp: annotation.timestamp || new Date().toISOString(),
        type: 'text',
        color: annotationColor,
        frameSize: annotation.borderShape === 'text-rectangle'
          ? DEFAULT_TEXT_RECTANGLE_FRAME_SIZE
          : (annotation.frameSize ?? (annotationFrameSize || 56.7)),
        isUploaded: false, // 新添加的标注默认未上传
        origin: 'manual',
        batchRunId: annotation.batchRunId || latestAutoBatchAnnotation?.batchRunId || null,
        qualityCorrection: !!(annotation.batchRunId || latestAutoBatchAnnotation?.batchRunId),
        qualityModified: false,
        isBatchGenerated: false // 标记为非批量生成
      });
      
      // 更新统计数据 - 手动添加（使用规则）
      setWeldStats(prev => ({
        ...prev,
        manuallyAdded: prev.manuallyAdded + 1
      }));
      
      // 保存当前状态
      const oldRule = { ...activeAnnotationRule };
      const oldRules = [...annotationRules];
      const oldContinuousRuleNumber = continuousRuleNumber;
      
      // 更新规则的当前序号
      const currentNum = continuousRuleNumberingEnabled
        ? continuousRuleNumber
        : (activeAnnotationRule.currentNumber !== undefined && activeAnnotationRule.currentNumber !== null
          ? activeAnnotationRule.currentNumber
          : activeAnnotationRule.startNumber);
      const increment = activeAnnotationRule.increment !== undefined && activeAnnotationRule.increment !== null
        ? activeAnnotationRule.increment 
        : 1;
      
      const updatedRule = {
        ...activeAnnotationRule,
        // 如果currentNum为null或undefined，保持为null
        currentNumber: currentNum !== undefined && currentNum !== null ? currentNum + increment : null,
        lastUsed: new Date().toISOString()
      };
      
      const updatedRules = annotationRules.map(rule => 
        rule.id === activeAnnotationRule.id ? updatedRule : rule
      );
      
      // 创建完整的添加命令，包含所有可能的状态变化
      const addWithRuleCommand = {
        description: `添加规则标注: ${newAnnotation.text}`,
        execute: () => {
          // 批量更新所有状态，React 18 会自动合并渲染
          setAnnotations(prev => {
            markAnnotationDraftDirty(newAnnotation.page);
            return [...prev, newAnnotation];
          });
          if (continuousRuleNumberingEnabled) {
            // 连续模式只推进共享焊口号，不覆盖各条规则原有的独立序号。
            setContinuousRuleNumber(currentNum !== undefined && currentNum !== null ? currentNum + 1 : 1);
          } else {
            setAnnotationRules(updatedRules);
            setActiveAnnotationRule(updatedRule);
          }
          setNewlyAddedAnnotations(prev => new Set([...prev, newAnnotation.id]));
          
          console.log(`📝 标记新添加的标注: ${newAnnotation.id}`);
          
          // 3秒后从新添加列表中移除，允许后续手动编辑产生撤销记录
          setTimeout(() => {
            console.log(`⏰ 从新添加列表中移除标注: ${newAnnotation.id}`);
            setNewlyAddedAnnotations(prev => {
              const newSet = new Set(prev);
              newSet.delete(newAnnotation.id);
              return newSet;
            });
          }, 3000); // 增加到3秒
        },
        undo: () => {
          // 只移除新添加的标注，保持其他标注的当前状态
          setAnnotations(prev => {
            markAnnotationDraftDirty(newAnnotation.page);
            return prev.filter(ann => ann.id !== newAnnotation.id);
          });
          if (continuousRuleNumberingEnabled) {
            setContinuousRuleNumber(oldContinuousRuleNumber);
          } else {
            setAnnotationRules(oldRules);
            setActiveAnnotationRule(oldRule);
          }
          
          // 也要从新添加列表中移除
          setNewlyAddedAnnotations(prev => {
            const newSet = new Set(prev);
            newSet.delete(newAnnotation.id);
            return newSet;
          });
        }
      };
      undoRedoSystem.executeCommand(addWithRuleCommand);
      logAuditEvent('weld_add_manual', {
        count: 1,
        page: newAnnotation.page || currentPage,
        weldText: newAnnotation.text || '',
        manualPages: 1,
        source: 'rule_annotation',
        batchRunIds: [newAnnotation.batchRunId].filter(Boolean)
      });
    } else {
      // 普通标注
      handleAnnotationAdd(annotation);
    }
  };

  // 处理标注点击跳转
  const handleAnnotationClick = useCallback((annotation) => {
    
    // 执行页面跳转和视觉反馈
    if (annotation.page) {
      setCurrentPage(annotation.page);
    }
    
    // 设置选中的标注并添加高亮效果
    setSelectedAnnotation(annotation.id);
    setSelectedAnnotationIds(previous => previous.length === 1 && previous[0] === annotation.id
      ? previous : [annotation.id]);
    lastSelectedAnnotationIdRef.current = annotation.id;
  }, []);

  const handleAnnotationSelectionChange = useCallback((annotationIds = []) => {
    const nextIds = Array.from(new Set(annotationIds.filter(Boolean)));
    setSelectedAnnotationIds(previous => previous.length === nextIds.length &&
      previous.every((id, index) => id === nextIds[index]) ? previous : nextIds);
    if (nextIds.length === 0) {
      setSelectedAnnotation(null);
      return;
    }

    const nextSelectedId = nextIds[nextIds.length - 1];
    setSelectedAnnotation(nextSelectedId);
    lastSelectedAnnotationIdRef.current = nextSelectedId;
  }, []);
  
  // 处理PDF标注双击直接编辑（不通过selectedAnnotation机制）
  const handleAnnotationDirectEdit = useCallback((annotation) => {
    console.log('🎯 PDF标注双击直接编辑:', annotation.text);
    
    // 执行页面跳转
    if (annotation.page) {
      setCurrentPage(annotation.page);
    }
    
    // 直接调用编辑函数，不设置selectedAnnotation
    if (annotationEditHandlerRef.current) {
      annotationEditHandlerRef.current(annotation);
    }
  }, []);

  // 处理管段号模式切换
  const handleTogglePipeSegmentMode = () => {
    if (!pipeSegmentMode) {
      // 关闭其他模式
      setAnnotationMode(false);
      // 清除当前选中的规则
      setActiveAnnotationRule(null);
      // 开启管段号模式
      setPipeSegmentMode(true);
    } else {
      setPipeSegmentMode(false);
    }
  };

  // 处理管段号起始序号变更
  const handlePipeSegmentStartLetterChange = (text) => {
    setPipeSegmentStartLetter(text);
  };

  // 处理管段号字体大小变更
  const handlePipeSegmentFontSizeChange = (size) => {
    setPipeSegmentFontSize(size);
  };

  const handleAnnotationPipeTagZeroPadCountChange = (width) => {
    const parsed = Number.parseInt(width, 10);
    setAnnotationPipeTagZeroPadCount(Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 8) : 0);
  };

  const handleAnnotationBorderShapeChange = useCallback((shape) => {
    setAnnotationBorderShape(shape);
    if (shape === 'pipe-tag') {
      setAnnotationFontSize(28);
    } else if (shape === 'text-rectangle') {
      setAnnotationFontSize(34);
      setAnnotationFrameSize(57);
    }
  }, []);

  // 处理重置管段号计数器
  const handleResetPipeSegmentCounterUI = () => {
    setPipeSegmentCounter(0);
  };

  // 处理材料编码开关切换
  const handleToggleMaterialEncoding = () => {
    const newState = !enableMaterialEncoding;
    
    // 更新React状态
    setEnableMaterialEncoding(newState);
    
    // 保存状态到localStorage，确保持久化
    try {
      localStorage.setItem('enableMaterialEncoding', JSON.stringify(newState));
    } catch (error) {
      // 静默处理错误
    }
    
    // 用户提示消息
    if (newState) {
      // 材料编码已启用
    } else {
      // 材料编码已禁用
    }
  };

  // 生成管段号序列的函数
  const generatePipeSegmentLetter = (counter) => {
    return getNextPipeSegmentLabel(pipeSegmentStartLetter || 'A', counter);
  };

  // 重置管段号计数器
  const handleResetPipeSegmentCounter = () => {
    setPipeSegmentCounter(0);
  };

  // 导出Excel功能
  // 处理相邻行之间材料编号重复的函数
  const {
    processAllMaterialNumbers,
    handleExportExcel,
  } = useAnnotationExcelExport({
    getCurrentProjectContext,
    annotations,
    totalPages,
    getCurrentProjectFileNamePart,
    pdfFileName,
    pageCache,
    pageRecognitionData,
    XLSX,
  });

  const {
    handleUploadTritium,
    handleTritiumUploadSubmit,
  } = useTritiumUpload({
    annotations,
    setUploadStats,
    totalPages,
    tritiumUploadForm,
    pdfFileName,
    setTritiumUploadModalVisible,
    processAllMaterialNumbers,
    markAnnotationDraftDirty,
    setAnnotations,
    handleAutoSaveToOriginalFile,
  });

  const {
    handleMergeEditablePDF,
    handleMergeEditablePdfFiles,
    handleRunEditablePdfMerge,
    handleSplitEditablePDF,
    handleSplitEditablePdfFile,
    handleRunEditablePdfSplit,
    editableMergeVisible,
    setEditableMergeVisible,
    editableMergeFiles,
    editableMergeLoading,
    editableSplitVisible,
    setEditableSplitVisible,
    editableSplitFile,
    editableSplitMode,
    setEditableSplitMode,
    editableSplitRanges,
    setEditableSplitRanges,
    editableSplitLoading,
  } = useEditablePdfTools();

  const {
    handleConfirmWeldAiTrainingSample,
    handleExportWeldAiTrainingSample,
  } = useWeldAiTraining({
    annotations,
    pageCache,
    pageRecognitionData,
    pdfFile,
    pdfDocumentForBatchSizing,
    getCurrentProjectContext,
    usesPageScopedMaterials,
    pdfFileName,
    setWeldAiSampleSubmitting,
    setWeldAiSampleExporting,
  });

  useEffect(() => {
    const localHost = ['127.0.0.1', 'localhost'].includes(window.location.hostname);
    const enabled = new URLSearchParams(window.location.search).get('codex-annotation-stress') === '1';
    if (!localHost || !enabled) return undefined;

    window.__luotuAnnotationStressApi = {
      addAnnotation: annotation => handleAnnotationAdd(annotation),
      batchAddAnnotations: items => handleBatchAddAnnotations(items),
      goToPage: page => handlePageChange(Math.max(1, Math.min(Number(totalPages) || 1, Number(page) || 1))),
      flushDraft: options => flushAnnotationDraft(options),
      exportBoth: () => handleExportPDF('both'),
      getState: () => {
        const currentAnnotations = annotationsRef.current || [];
        return {
          annotations: currentAnnotations.length,
          annotatedPages: new Set(currentAnnotations.map(item => Number(item?.page)).filter(Boolean)).size,
          annotationJsonBytes: new Blob([JSON.stringify(currentAnnotations)]).size,
          history: undoRedoSystem.getHistoryInfo(),
          newlyAddedAnnotations: newlyAddedAnnotations.size,
          recognitionCache: pageCache.getStats(),
          lastLocalDraftSave: window.__luotuLastLocalDraftSave || null,
          localDraftSaveHistory: window.__luotuLocalDraftSaveHistory || [],
          currentPage: Number(currentPageForDraftRef.current) || 1,
          totalPages: Number(totalPages) || 0
        };
      },
      getPageAnnotationCount: page => (annotationsRef.current || [])
        .reduce((count, item) => count + (Number(item?.page) === Number(page) ? 1 : 0), 0),
      beginRecognitionStress: () => pageCache.enableBatchMode(Number(currentPageForDraftRef.current) || 1),
      seedRecognitionPage: (page, detectionCount = 80, materialCount = 20) => {
        const pageNum = Number(page) || 1;
        const detections = Array.from({ length: Number(detectionCount) || 0 }, (_, index) => ({
          id: `stress-detection-${pageNum}-${index}`,
          text: `OCR-${pageNum}-${index}-PIPE-WELD-MATERIAL`,
          confidence: 0.91,
          bbox: [index * 3, index * 2, index * 3 + 80, index * 2 + 24],
          points: [[index, index], [index + 80, index], [index + 80, index + 24], [index, index + 24]]
        }));
        const materials = Array.from({ length: Number(materialCount) || 0 }, (_, index) => ({
          materialId: `${pageNum}-${index}`,
          description: `STRESS MATERIAL DESCRIPTION PAGE ${pageNum} ITEM ${index}`,
          specification: `A106-B-${index % 8}`,
          materialCode: `CODE-${pageNum}-${index}`,
          quantity: String((index % 5) + 1),
          pipelineNumber: `PIPE-${String(pageNum).padStart(4, '0')}`,
          sourcePage: pageNum,
          rawLogicalRow: [`${index + 1}`, 'PIPE', 'A106-B', `CODE-${pageNum}-${index}`, '1']
        }));
        updatePageRecognitionData(pageNum, {
          drawingNumber: `DRAWING-${String(pageNum).padStart(4, '0')}`,
          pipelineNumber: `PIPE-${String(pageNum).padStart(4, '0')}`,
          pageNumber: String(pageNum),
          detections,
          materials,
          rawLogicalRows: materials.map(item => item.rawLogicalRow),
          scaffolds: materials.slice(0, 8).map((item, index) => ({
            id: `S-${pageNum}-${index}`,
            text: `SUPPORT-${index}`,
            sourcePage: pageNum
          }))
        }, true);
        updatePageRecognitionStatus(pageNum, 'completed', true);
      },
      finishRecognitionStress: page => {
        pageCache.cleanup(Number(page) || Number(totalPages) || 1);
        pageCache.disableBatchMode();
        return pageCache.getStats();
      },
      getRecognitionStressState: () => ({
        ...pageCache.getStats(),
        fullDataJsonBytes: new Blob([JSON.stringify(pageCache.dataStore || {})]).size,
        lightDataJsonBytes: new Blob([JSON.stringify(pageCache.lightDataStore || {})]).size,
        statusJsonBytes: new Blob([JSON.stringify(pageCache.statusStore || {})]).size
      })
    };
    return () => {
      delete window.__luotuAnnotationStressApi;
    };
  }, [
    flushAnnotationDraft,
    handleAnnotationAdd,
    newlyAddedAnnotations.size,
    pageCache,
    totalPages,
    undoRedoSystem,
    updatePageRecognitionData,
    updatePageRecognitionStatus
  ]);

  useWorkspaceShortcuts({
    documentState,
    draftPersistence,
    setWeldStats,
    undoRedoSystem,
    logAuditEvent,
    selection: {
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
    },
    actions: {
      handleUndo,
      handleRedo,
      handlePrint,
      handleOpenPDFClick,
      handleQuickSave,
      handleToggleAnnotationMode,
      handleTogglePipeSegmentMode,
      handlePageChange,
      handleScaleChange,
    },
    annotationTools: {
      annotationMode,
      annotationBorderShape,
      setAnnotationBorderShape,
      setRulesVisible,
      rulesVisible,
      pipeSegmentMode,
    },
  });

  const hasPdfOpen = Boolean(pdfFile);
  const showWelcomeDragOverlay = dragHintMode === 'welcome';
  const showReplaceDragHint = dragHintMode === 'replace';
  const selectedWeldAnnotationsForToolbar = useMemo(() => {
    const ids = selectedAnnotationIds.length > 0
      ? selectedAnnotationIds
      : [selectedAnnotation].filter(Boolean);
    if (!ids.length) return [];
    const idSet = new Set(ids);
    return annotations.filter(annotation => (
      idSet.has(annotation.id) &&
      annotation.remark !== '管段号'
    ));
  }, [annotations, selectedAnnotation, selectedAnnotationIds]);

  const selectedAnnotationFontTools = useMemo(() => {
    if (!selectedWeldAnnotationsForToolbar.length) {
      return { visible: false };
    }

    const hasSplit = selectedWeldAnnotationsForToolbar.some(annotation => annotation.borderShape === 'split-circle');
    const hasRegular = selectedWeldAnnotationsForToolbar.some(annotation => annotation.borderShape !== 'split-circle');
    const getCommonValue = (field) => {
      const values = selectedWeldAnnotationsForToolbar
        .map(annotation => annotation[field])
        .filter(value => value !== undefined && value !== null);
      if (!values.length) return undefined;
      return values.every(value => value === values[0]) ? values[0] : undefined;
    };

    return {
      visible: true,
      count: selectedWeldAnnotationsForToolbar.length,
      mixedType: hasSplit && hasRegular,
      type: hasSplit && !hasRegular ? 'split-circle' : 'regular',
      fontSize: getCommonValue('fontSize'),
      topFontSize: getCommonValue('topFontSize'),
      bottomFontSize: getCommonValue('bottomFontSize')
    };
  }, [selectedWeldAnnotationsForToolbar]);

  const handleSelectedAnnotationFontChange = useCallback((field, value) => {
    if (!field || value === undefined || value === null || !selectedWeldAnnotationsForToolbar.length) return;

    const hasSplit = selectedWeldAnnotationsForToolbar.some(annotation => annotation.borderShape === 'split-circle');
    const hasRegular = selectedWeldAnnotationsForToolbar.some(annotation => annotation.borderShape !== 'split-circle');
    if (hasSplit && hasRegular) {
      message.warning('普通标注和分栏圆形标注不能混合批量修改字体');
      return;
    }

    const updatesById = {};
    selectedWeldAnnotationsForToolbar.forEach(annotation => {
      if (annotation.borderShape === 'split-circle') {
        if (field !== 'topFontSize' && field !== 'bottomFontSize') return;
        updatesById[annotation.id] = { [field]: value };
      } else {
        if (field !== 'fontSize') return;
        updatesById[annotation.id] = { fontSize: value };
      }
    });

    if (Object.keys(updatesById).length === 0) return;
    handleBatchAnnotationUpdates(updatesById, `批量修改标注字体 (${Object.keys(updatesById).length}个)`);
  }, [handleBatchAnnotationUpdates, selectedWeldAnnotationsForToolbar]);

  return (
    <AppContainer
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
    >
        <Toolbar
          currentPage={currentPage}
          totalPages={totalPages}
          scale={scale}
          onPageChange={handlePageChange}
          onScaleChange={handleScaleChange}
          onFileSelect={handleOpenPDFClick}

          onSearch={handleSearch}
          onSearchNext={handleSearchNext}
          onSearchPrev={handleSearchPrev}
          searchText={searchText}
          searchResults={searchResults}
          currentSearchIndex={currentSearchIndex}
          annotationMode={annotationMode}
          onToggleAnnotationMode={handleToggleAnnotationMode}
          // 移除不需要的标注工具相关props
          annotationColor={annotationColor}
          onAnnotationColorChange={setAnnotationColor}
          annotationFontSize={annotationFontSize}
          onAnnotationFontSizeChange={setAnnotationFontSize}
          annotationTopFontSize={annotationTopFontSize}
          onAnnotationTopFontSizeChange={setAnnotationTopFontSize}
          annotationBottomFontSize={annotationBottomFontSize}
          onAnnotationBottomFontSizeChange={setAnnotationBottomFontSize}
          annotationFrameSize={annotationFrameSize}
          onAnnotationFrameSizeChange={setAnnotationFrameSize}
          annotationBorderShape={annotationBorderShape}
          onAnnotationBorderShapeChange={handleAnnotationBorderShapeChange}
          annotationPipeTagRotation={annotationPipeTagRotation}
          onAnnotationPipeTagRotationChange={setAnnotationPipeTagRotation}
          annotationPipeTagZeroPadCount={annotationPipeTagZeroPadCount}
          onAnnotationPipeTagZeroPadCountChange={handleAnnotationPipeTagZeroPadCountChange}
          selectedAnnotationFontTools={selectedAnnotationFontTools}
          onSelectedAnnotationFontChange={handleSelectedAnnotationFontChange}
          onToggleRulesPanel={() => setRulesVisible(visible => !visible)}
          rulesPanelVisible={rulesVisible}
          onQuickSave={handleQuickSave}
          onPrint={handlePrint}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canUndo={undoRedoSystem.canUndo}
          canRedo={undoRedoSystem.canRedo}
          onTogglePipeSegmentMode={handleTogglePipeSegmentMode}
          pipeSegmentMode={pipeSegmentMode}
          pipeSegmentStartLetter={pipeSegmentStartLetter}
          onPipeSegmentStartLetterChange={handlePipeSegmentStartLetterChange}
          pipeSegmentFontSize={pipeSegmentFontSize}
          onPipeSegmentFontSizeChange={handlePipeSegmentFontSizeChange}
          onResetPipeSegmentCounter={handleResetPipeSegmentCounterUI}
          onExportExcel={handleExportExcel}
          onExportPDF={handleExportPDF}
          onConfirmWeldAiTrainingSample={handleConfirmWeldAiTrainingSample}
          onExportWeldAiTrainingSample={handleExportWeldAiTrainingSample}
          weldAiSampleSubmitting={weldAiSampleSubmitting}
          weldAiSampleExporting={weldAiSampleExporting}
          onMergeEditablePDF={handleMergeEditablePDF}
          onSplitEditablePDF={handleSplitEditablePDF}
          templateUploaded={templateUploaded}
          templateMaterialArea={currentTemplate?.materialArea}
          pdfFile={pdfFile}
          ocrContext={ocrContext}
          enableMaterialEncoding={enableMaterialEncoding}
          onToggleMaterialEncoding={handleToggleMaterialEncoding}
          scaffoldTemplateUploaded={scaffoldTemplateUploaded}
          mixedTemplateUploaded={mixedTemplateUploaded}
          onUploadTritium={handleUploadTritium}
          // OCR服务状态相关
          ocrServerStatus={ocrServerStatus}
          mineruServerStatus={mineruServerStatus}
          onRestartOCRServer={handleRestartOCRServer}
          // 区域删除相关
          areaDeleteMode={areaDeleteMode}
          areaDeleteType={areaDeleteType}
          onToggleAreaDeleteMode={handleToggleAreaDeleteMode}
          // Web端缩放
          canvasPerformanceMode={canvasPerformanceMode}
          onCanvasPerformanceModeChange={handleCanvasPerformanceModeChange}
          pageRenderingMode={pageRenderingMode}
          onPageRenderingModeChange={handlePageRenderingModeChange}
          weldAdjustmentAvailable={weldAdjustmentToolbarState.available}
          weldAdjustmentMode={weldAdjustmentToolbarState.mode}
          onWeldAdjustmentAction={(key) => weldAdjustmentToolbarState.handleAction?.({ key })}
        />
        {!isElectron() && (
          <DraftSaveStatus store={draftSaveHealthRef.current} hasDocument={hasPdfOpen} onRetry={handleRetryDraftSave}
            onExport={() => handleExportPDF('editable')} onRecover={handleOpenDraftRecovery}
            pageCacheContainerRef={pageCacheStatusContainerRef} />
        )}
        <ContentContainer>
          
          {/* 左侧统计面板 */}
          <StatsPanel 
            visible={true}
            stats={weldStats}
            debugButtonsRef={debugButtonsContainerRef}
            onUploadClick={handleH3yunUpload}
          />

          <MainContent>
            {!hasPdfOpen ? (
              // 没有打开PDF时显示欢迎屏幕
              <WelcomeScreen onFileSelect={handleOpenPDFClick} />
            ) : (
              // 已打开PDF时显示PDF查看器
              <PDFViewer
                key={`${forceUpdateKey}:${pageRenderingMode}`}
                file={pdfFile}
                pdfFilePath={pdfFilePath}
                currentPage={currentPage}
                scale={scale}
                canvasPerformanceMode={canvasPerformanceMode}
                pageRenderingMode={pageRenderingMode}
                viewMode={viewMode}
                onPageChange={handlePageChange}
                onScaleChange={handleScaleChange}
                onTotalPagesChange={setTotalPages}
                onPageSizeChange={setPageSize}
                onPdfDocumentChange={setPdfDocumentForBatchSizing}
                searchText={searchText}
                searchResults={searchResults}
                currentSearchIndex={currentSearchIndex}
                annotationMode={annotationMode}
                annotations={annotations}
                annotationPageIndex={annotationPageIndex}
                batchSequenceState={batchSequenceDraftState}
                onBatchSequenceStateChange={handleBatchSequenceStateChange}
                annotationColor={annotationColor}
                annotationFontSize={annotationFontSize}
                annotationTopFontSize={annotationTopFontSize}
                annotationBottomFontSize={annotationBottomFontSize}
                annotationFrameSize={annotationFrameSize}
                annotationBorderShape={annotationBorderShape}
                annotationPipeTagRotation={annotationPipeTagRotation}
                annotationPipeTagZeroPadCount={annotationPipeTagZeroPadCount}
                activeAnnotationRule={effectiveActiveAnnotationRule}
                annotationRules={annotationRules}
                onAnnotationAdd={handleAnnotationAddWithRule}
                onAnnotationUpdate={handleAnnotationUpdate}
                onAnnotationMoveCommit={handleAnnotationMoveCommit}
                onBatchAnnotationUpdates={handleBatchAnnotationUpdates}
                onAnnotationDelete={handleAnnotationDelete}
                onAddScaffoldAnnotation={handleAddScaffoldAnnotation}
                onBatchAddScaffoldAnnotations={handleBatchAddScaffoldAnnotations}
                onBatchAddAnnotations={handleBatchAddAnnotations}
                onApplyWeldAdjustment={handleApplyWeldAdjustment}
                selectedAnnotation={selectedAnnotation}
                selectedAnnotationIds={selectedAnnotationIds}
                onAnnotationClick={handleAnnotationClick}
                onAnnotationSelectionChange={handleAnnotationSelectionChange}
                onAnnotationEdit={handleAnnotationDirectEdit}
                pageRecognitionData={pageRecognitionData}
                onPageTextDetectionsChange={handlePageTextDetectionsChange}
                onMaterialRowsChange={handleMaterialRowsChange}
                materialRows={materialBindingRows}
                materialScope={usesPageScopedMaterials(getCurrentProjectContext()) ? 'page' : 'pipeline'}
                projectName={getCurrentProjectContext().projectName}
                onExecuteUndoableCommand={undoRedoSystem.executeCommand}
                recognitionCache={pageCache}
                pipeSegmentMode={pipeSegmentMode}
                pipeSegmentCounter={pipeSegmentCounter}
                onPipeSegmentCounterUpdate={setPipeSegmentCounter}
                pipeSegmentStartLetter={pipeSegmentStartLetter}
                pipeSegmentFontSize={pipeSegmentFontSize}
                generatePipeSegmentLetter={generatePipeSegmentLetter}
                rulesPanelVisible={rulesVisible}
                areaDeleteMode={areaDeleteMode}
                onAreaDelete={handleAreaDelete}
                onPdfPointerPositionChange={handlePdfPointerPositionChange}
                debugButtonsContainerRef={debugButtonsContainerRef}
                pageCacheStatusContainerRef={!isElectron() ? pageCacheStatusContainerRef : undefined}
                onWeldAdjustmentStateChange={setWeldAdjustmentToolbarState}
              />
            )}

            <ReplaceDragFrame $show={showReplaceDragHint} />
            <ReplaceDragBadge $show={showReplaceDragHint}>
              松开以替换当前 PDF
            </ReplaceDragBadge>
          </MainContent>
          
          <RulesPanelErrorBoundary
            resetKey={rulesVisible}
            onError={() => {
              setRulesVisible(false);
              message.error('右侧标注管理栏出现异常，已自动收起，落图内容未受影响');
            }}
          >
            <AnnotationRulesPanel
              visible={rulesVisible}
              rules={annotationRules}
              activeRule={activeAnnotationRule}
              onRulesChange={setAnnotationRules}
              onActiveRuleChange={setActiveAnnotationRule}
              continuousNumberingEnabled={continuousRuleNumberingEnabled}
              continuousNumber={continuousRuleNumber}
              onContinuousNumberingChange={handleContinuousRuleNumberingChange}
              onContinuousNumberChange={setContinuousRuleNumber}
              onWeldingAnnotate={handleWeldingAnnotate}
              annotationMode={annotationMode}
              annotations={annotations}
              currentPageAnnotations={currentPageAnnotations}
              currentPageAnnotationRevision={currentPageAnnotationRevision}
              onAnnotationClick={handleAnnotationClick}
              onAnnotationUpdate={handleAnnotationUpdate}
              onBatchAnnotationUpdates={handleBatchAnnotationUpdates}
              onAnnotationDelete={handleAnnotationDelete}
              onClearAllAnnotations={handleClearAllAnnotations}
              selectedAnnotation={selectedAnnotation}
              selectedAnnotationIds={selectedAnnotationIds}
              onAnnotationSelectionChange={handleAnnotationSelectionChange}
              onExecuteUndoableCommand={undoRedoSystem.executeCommand}
              onToggle={() => setRulesVisible(visible => !visible)}
              onAnnotationEditCallback={(handler) => {
                annotationEditHandlerRef.current = handler;
              }}
              materialRows={materialBindingRows}
              currentPage={currentPage}
              pdfDocument={pdfDocumentForBatchSizing}
            />
          </RulesPanelErrorBoundary>
        </ContentContainer>
        {recoveryDialog.open && <DraftRecoveryModal {...recoveryDialog} onRestore={handleRestoreAnnotationDraft}
          onClose={handleCloseDraftRecovery} onChoosePdf={handleOpenPDFClick} />}
        
        {/* OCR进度弹窗 */}
        <OCRProgressModal
          visible={progressModalVisible}
          onCancel={() => setProgressModalVisible(false)}
        />

        {/* 可视化识别结果面板 */}
        <VisualizationPanel
          visible={visualizationPanelVisible}
          recognitionData={recognitionData}
          recognitionStatus={recognitionStatus}
          onClose={() => {
            setVisualizationPanelVisible(false);
            // 关闭面板时不清除识别数据，保持页面状态
          }}
          onClearAll={handleClearAllRecognitionData}
          onClearCurrent={handleClearCurrentRecognitionData}
          onDataChange={handleRecognitionDataChange}
          currentPage={currentPage}
        />

        {/* OCR结果表格 */}
        <PdfExportProgress />
        <OCRResultsTable
          visible={ocrResultsVisible}
          onCancel={() => setOcrResultsVisible(false)}
          results={currentOcrResults}
          title="OCR识别结果与焊口关联"
          onExport={handleExportOcrResults}
          onAssociate={handleOcrAssociation}
          isScaffoldMode={scaffoldTemplateUploaded && isScaffoldTemplate(currentTemplate)}
        />

        {/* 拖拽提示遮罩 */}
        <DragOverlay $show={showWelcomeDragOverlay}>
          <DragOverlayText>
            📄 拖放PDF文件到此处打开
          </DragOverlayText>
        </DragOverlay>

        {h3ProjectSelectorVisible && (
          <Modal
            title="选择氚云项目"
            open={h3ProjectSelectorVisible}
            onOk={handleConfirmH3ProjectSelection}
            onCancel={handleCancelH3ProjectSelection}
            okText="确认并打开PDF"
            cancelText="取消"
            confirmLoading={h3ProjectsLoading}
            destroyOnClose
            width={520}
          >
            <div style={{ lineHeight: 1.8 }}>
              <p>请先选择项目，再继续打开PDF。</p>
              <select
                value={selectedH3ProjectValue}
                onChange={event => {
                  setSelectedH3ProjectValue(event.target.value);
                  if (event.target.value) {
                    setManualH3ProjectName('');
                  }
                }}
                disabled={h3ProjectsLoading}
                style={{
                  width: '100%',
                  height: 34,
                  padding: '4px 8px',
                  border: '1px solid #d9d9d9',
                  borderRadius: 6,
                  background: h3ProjectsLoading ? '#f5f5f5' : '#fff'
                }}
              >
                <option value="">
                  {h3ProjectsLoading
                    ? '加载中...'
                    : (manualH3ProjectName.trim() && filteredH3ProjectOptions.length === 0 ? '未匹配到项目，可手动输入' : '请选择项目')}
                </option>
                {filteredH3ProjectOptions.map(project => (
                  <option key={project.value} value={project.value}>
                    {project.name}
                  </option>
                ))}
              </select>
              <Input
                value={manualH3ProjectName}
                onChange={event => {
                  setManualH3ProjectName(event.target.value);
                  if (event.target.value.trim()) {
                    setSelectedH3ProjectValue('');
                  }
                }}
                placeholder="输入项目关键字联想筛选；下拉框没有时可手动输入"
                style={{ marginTop: 10 }}
              />
              <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: '#8c8c8c', fontSize: 12 }}>
                  {h3ProjectsLoading ? '正在加载项目...' : `匹配 ${filteredH3ProjectOptions.length} / ${h3ProjectOptions.length} 个项目`}
                </span>
                <Button type="link" size="small" onClick={loadH3ProjectOptions} style={{ padding: 0 }}>
                  刷新项目
                </Button>
              </div>
            </div>
          </Modal>
        )}
        
        {/* 氚云上传信息Modal - 数据工作日志 */}
        <Modal
          title="上传工作日志"
          open={tritiumUploadModalVisible}
          onOk={() => tritiumUploadForm.submit()}
          onCancel={() => setTritiumUploadModalVisible(false)}
          okText="确认上传"
          cancelText="取消"
          width={500}
        >
          <Form
            form={tritiumUploadForm}
            layout="vertical"
            onFinish={handleTritiumUploadSubmit}
          >
            <Form.Item
              label="姓名"
              name="userName"
              rules={[{ required: true, message: '请输入姓名' }]}
              extra="填写数据处理人员的姓名"
            >
              <Input placeholder="请输入您的姓名" />
            </Form.Item>

            <Form.Item
              label="人员类型"
              name="personnelType"
              initialValue="数据组成员"
            >
              <Input placeholder="请输入人员类型" />
            </Form.Item>
            
            <Form.Item
              label="时间"
              name="date"
              initialValue={new Date().toISOString().split('T')[0]}
              rules={[{ required: true, message: '请输入日期' }]}
              extra="请确认当前日期"
            >
              <Input placeholder="YYYY-MM-DD" />
            </Form.Item>
            
            <Form.Item
              label="项目名称"
              name="projectName"
              extra="填写项目或任务的名称"
            >
              <Input placeholder="请输入项目名称" />
            </Form.Item>
            
            <Form.Item
              label="处理张数"
              name="pageCount"
              extra="填写本次处理的PDF页数"
            >
              <InputNumber 
                min={1} 
                style={{ width: '100%' }}
                placeholder="请输入处理的页数" 
              />
            </Form.Item>
            
            <Form.Item
              label="工时 (小时)"
              name="workHours"
              rules={[{ required: true, message: '请输入工时' }]}
              extra="填写本次工作花费的时间"
            >
              <InputNumber 
                min={0} 
                step={0.5}
                style={{ width: '100%' }}
                placeholder="请输入工时" 
              />
            </Form.Item>

            <Form.Item
              label="焊口数量"
              name="weldCount"
              initialValue={annotations.length}
              extra="当前标注的焊口总数（可修改）"
            >
              <InputNumber 
                min={0}
                style={{ width: '100%' }}
                placeholder="请输入焊口数量" 
              />
            </Form.Item>
            
            <div style={{ marginTop: 16, padding: 12, background: '#e6f7ff', borderRadius: 4, border: '1px solid #91d5ff' }}>
              <div style={{ marginBottom: 8, color: '#1890ff' }}>
                <span style={{ fontWeight: 'bold' }}>📊 本次工作统计：</span>
              </div>
              <div style={{ lineHeight: '1.8' }}>
                <div>✓ 待上传焊口：<strong>{uploadStats.weldCount}</strong> 条</div>
                <div>✓ 涉及页数：<strong>{uploadStats.pageCount}</strong> 页</div>
                <div>✓ 文件名称：<strong>{pdfFileName || '未命名'}</strong></div>
              </div>
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed #91d5ff', fontSize: '12px', color: '#666' }}>
                💡 提示：上传后将在氚云"数据工作日志"中创建一条记录
              </div>
            </div>
          </Form>
        </Modal>

        <Modal
          title="合并可编辑版PDF"
          open={editableMergeVisible}
          onOk={handleRunEditablePdfMerge}
          onCancel={() => setEditableMergeVisible(false)}
          okText="开始合并"
          cancelText="取消"
          confirmLoading={editableMergeLoading}
          width={640}
        >
          <div style={{ lineHeight: 1.8 }}>
            <p>请选择两份或多份由本工具导出的“可编辑版PDF”。系统会按选择顺序合并页面，并把每份PDF内的可编辑标注重新写入合并后的文件。</p>
            <input
              type="file"
              accept="application/pdf,.pdf"
              multiple
              onChange={handleMergeEditablePdfFiles}
              style={{ margin: '8px 0 12px' }}
            />
            {editableMergeFiles.length > 0 && (
              <div style={{ padding: 12, background: '#fafafa', border: '1px solid #eee', borderRadius: 4 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>合并顺序：</div>
                {editableMergeFiles.map((file, index) => (
                  <div key={`${file.name}-${file.size}-${index}`}>
                    {index + 1}. {file.name}
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 12, color: '#666', fontSize: 13 }}>
              注意：外部平台合并PDF通常会丢失可编辑标注附件；使用此功能合并后，标注页码会自动偏移并继续可编辑。
            </div>
          </div>
        </Modal>

        <Modal
          title="拆分可编辑版PDF"
          open={editableSplitVisible}
          onOk={handleRunEditablePdfSplit}
          onCancel={() => setEditableSplitVisible(false)}
          okText="开始拆分"
          cancelText="取消"
          confirmLoading={editableSplitLoading}
          width={640}
        >
          <div style={{ lineHeight: 1.8 }}>
            <p>请选择一份由本工具导出的“可编辑版PDF”。系统会拆分页面，并把对应页码内的可编辑标注重新写入拆分后的文件。</p>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleSplitEditablePdfFile}
              style={{ margin: '8px 0 12px' }}
            />
            {editableSplitFile && (
              <div style={{ padding: 12, background: '#fafafa', border: '1px solid #eee', borderRadius: 4, marginBottom: 12 }}>
                已选择：{editableSplitFile.name}
              </div>
            )}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>拆分方式：</div>
              <select
                value={editableSplitMode}
                onChange={event => setEditableSplitMode(event.target.value)}
                style={{ width: '100%', height: 34, border: '1px solid #d9d9d9', borderRadius: 4, padding: '0 8px' }}
              >
                <option value="ranges">按页码范围拆分</option>
                <option value="single">每页拆成一份</option>
              </select>
            </div>
            {editableSplitMode === 'ranges' && (
              <div>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>页码范围：</div>
                <Input.TextArea
                  value={editableSplitRanges}
                  onChange={event => setEditableSplitRanges(event.target.value)}
                  placeholder="例如：1-5,6-10,11"
                  autoSize={{ minRows: 2, maxRows: 4 }}
                />
              </div>
            )}
            <div style={{ marginTop: 12, color: '#666', fontSize: 13 }}>
              注意：拆分后的PDF会重新计算标注页码。例如原第6页拆成新文件后，会变成新文件第1页，并继续可编辑。
            </div>
          </div>
        </Modal>

        {/* 氚云上传弹窗 */}
        <H3yunUploadModal
          visible={h3yunUploadVisible}
          onClose={() => setH3yunUploadVisible(false)}
          stats={weldStats}
          annotations={annotations}
          pdfFileName={pdfFileName}
        />
        </AppContainer>
  );
}

// 主App组件，提供OCR Context
function App() {
  return (
    <ConfigProvider locale={zhCN}>
      <OCRProvider>
        <AppContent />
      </OCRProvider>
    </ConfigProvider>
  );
}

export default App;
