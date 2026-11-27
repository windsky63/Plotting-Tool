import { useRef, useState, useCallback, useEffect } from "react";
import { createDraftSaveHealth } from "../../utils/draftSaveHealth";
import { isElectron } from "../../utils/platformDetect";
import { collectChangedAnnotationPages, acknowledgeCheckpointPages } from "../../utils/annotationCheckpoint";
import { getPageAnnotationRevision, getPageAnnotations } from "../../utils/pageAnnotationIndex";
import { saveCloudAnnotationDraftOffMainThread, saveLocalAnnotationDraftOffMainThread } from "../../utils/annotationDraftPersistenceWorker";
import { message } from "antd";
import { createBoundedDraftScheduler } from "../../utils/boundedDraftScheduler";
import { clearLatestAnnotationDraft, markLatestAnnotationDraftSaved, saveEmergencyAnnotationDraft } from "../../utils/annotationDraftStore";

// Own local/cloud checkpoints, save queues, health state and unload handling.
export default function useAnnotationDraftPersistence({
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
}) {
  const currentPdfDraftInfoRef = useRef(null);
  const currentPageForDraftRef = useRef(currentPage);
  useEffect(() => {
    currentPageForDraftRef.current = currentPage;
  }, [currentPage]);

  const annotationDraftDirtyRef = useRef(false);
  const annotationDraftFlushTimerRef = useRef(null);
  const annotationDraftSaveInFlightRef = useRef(null);
  const annotationDraftSaveErrorShownRef = useRef(false);
  const latestAnnotationDraftRef = useRef(null);
  const localAnnotationDraftInitializedRef = useRef(false);
  const localAnnotationDraftFullCheckpointVersionRef = useRef(1);
  const localAnnotationDraftCompletedFullVersionRef = useRef(0);
  const annotationDraftDirtyPageVersionsRef = useRef(new Map());
  const annotationCheckpointPagesRef = useRef(new Map());
  const annotationCheckpointIndexRef = useRef(null);
  const annotationCheckpointRetryRef = useRef(null);
  const [annotationCheckpointRetryNonce, setAnnotationCheckpointRetryNonce] = useState(0);
  const annotationCheckpointInFlightRef = useRef(false);
  
  const startupDraftPromptShownRef = useRef(false);
  const startupRecoveryHandlersRef = useRef({});
  const pdfDraftSummaryRef = useRef(null);
  const cloudRecoveryPrefetchRef = useRef(null);
  const recoveryCompletionRef = useRef(null);
  const [recoveryDialog, setRecoveryDialog] = useState({open: false});
  const annotationEditRevisionRef = useRef(0);
  const annotationEditSessionRef = useRef(`session_${Date.now()}_${Math.random().toString(36).slice(2)}`);
  const cloudAnnotationDraftSchedulerRef = useRef(null);
  const cloudAnnotationDraftGenerationRef = useRef(0);
  const localAnnotationDraftPendingSinceRef = useRef(null);
  const cloudAnnotationDraftInFlightRef = useRef(null);
  const latestCloudAnnotationDraftRef = useRef(null);
  const cloudAnnotationDraftErrorShownRef = useRef(false);
  const cloudAnnotationDraftUnsupportedRef = useRef(false);
  const [, setCloudAnnotationDraftStatus] = useState('idle');
  const draftSaveHealthRef = useRef(null);
  if (!draftSaveHealthRef.current) draftSaveHealthRef.current = createDraftSaveHealth();

  // 添加选中标注状态
  
  const markAnnotationDraftDirty = useCallback((pages = null) => {
    if (isElectron() || !currentPdfDraftInfoRef.current) {
      return;
    }
    annotationDraftDirtyRef.current = true;
    annotationEditRevisionRef.current += 1;
    draftSaveHealthRef.current.edited(annotationEditRevisionRef.current);
    setCloudAnnotationDraftStatus(status => status === 'saved' ? 'pending' : status);
    // Callers that cannot identify every affected page force one complete
    // checkpoint. Ordinary per-page annotation work supplies its page number
    // and thereafter sends only that page to the persistence worker.
    if (pages == null) localAnnotationDraftFullCheckpointVersionRef.current += 1;
    const normalizedPages = Array.isArray(pages)
      ? pages
      : [pages == null ? currentPageForDraftRef.current : pages];
    normalizedPages.forEach(pageValue => {
      const page = Number(pageValue);
      if (!Number.isInteger(page) || page < 1) return;
      const versions = annotationDraftDirtyPageVersionsRef.current;
      versions.set(page, Number(versions.get(page) || 0) + 1);
    });
  }, []);

  const handleBatchSequenceStateChange = useCallback((nextState) => {
    setBatchSequenceDraftState(nextState || null);
    markAnnotationDraftDirty();
  }, [markAnnotationDraftDirty]);

  // Observe committed page revisions rather than one particular editing entry
  // point. This covers batches, moves, deletes and undo/redo alike.
  useEffect(() => {
    const previous = annotationCheckpointIndexRef.current;
    annotationCheckpointIndexRef.current = annotationPageIndex;
    if (!annotationDraftDirtyRef.current || !previous) return;
    const changed = collectChangedAnnotationPages(previous, annotationPageIndex);
    if (changed.length) {
      markAnnotationDraftDirty(changed);
      changed.forEach(page => annotationCheckpointPagesRef.current.set(
        page, getPageAnnotationRevision(annotationPageIndex, page)));
    }
  }, [annotationPageIndex, markAnnotationDraftDirty]);

  const resetAnnotationDraftState = useCallback(() => {
    draftSaveHealthRef.current.reset();
    cloudAnnotationDraftGenerationRef.current += 1;
    cloudAnnotationDraftSchedulerRef.current?.cancel();
    localAnnotationDraftPendingSinceRef.current = null;
    annotationDraftDirtyRef.current = false;
    annotationDraftSaveErrorShownRef.current = false;
    latestAnnotationDraftRef.current = null;
    localAnnotationDraftInitializedRef.current = false;
    localAnnotationDraftFullCheckpointVersionRef.current += 1;
    localAnnotationDraftCompletedFullVersionRef.current = 0;
    annotationDraftDirtyPageVersionsRef.current.clear();
    latestCloudAnnotationDraftRef.current = null;
    annotationCheckpointPagesRef.current.clear();
    clearTimeout(annotationCheckpointRetryRef.current);
    annotationCheckpointRetryRef.current = null;
    annotationCheckpointInFlightRef.current = false;
    cloudAnnotationDraftErrorShownRef.current = false;
    cloudAnnotationDraftUnsupportedRef.current = false;
    setCloudAnnotationDraftStatus('idle');
    if (annotationDraftFlushTimerRef.current) {
      clearTimeout(annotationDraftFlushTimerRef.current);
      annotationDraftFlushTimerRef.current = null;
    }
  }, []);

  const persistCloudAnnotationDraft = useCallback((draftToSave) => {
    if (isElectron() || cloudAnnotationDraftUnsupportedRef.current || !draftToSave?.fileInfo?.fingerprint) {
      return Promise.resolve(null);
    }

    latestCloudAnnotationDraftRef.current = draftToSave;

    if (cloudAnnotationDraftInFlightRef.current) {
      return cloudAnnotationDraftInFlightRef.current;
    }

    setCloudAnnotationDraftStatus('saving');
    draftSaveHealthRef.current.started('cloud');
    cloudAnnotationDraftSchedulerRef.current?.cancel();
    const generation = cloudAnnotationDraftGenerationRef.current;

    const runSave = (currentDraft) => {
      let failed = false;
      return saveCloudAnnotationDraftOffMainThread(currentDraft)
      .then((result) => {
        if (generation !== cloudAnnotationDraftGenerationRef.current) return result;
        draftSaveHealthRef.current.saved('cloud', currentDraft.editRevision);
        cloudAnnotationDraftErrorShownRef.current = false;
        setCloudAnnotationDraftStatus(currentDraft.editRevision === annotationEditRevisionRef.current ? 'saved' : 'pending');
        return result;
      })
      .catch((error) => {
        failed = true;
        if (generation !== cloudAnnotationDraftGenerationRef.current) return null;
        console.warn('保存云端标注草稿失败:', error);
        setCloudAnnotationDraftStatus('error');
        draftSaveHealthRef.current.failed('cloud', error?.status === 404
          ? '云端草稿接口不可用，请联系管理员检查服务' : error);
        if (error?.status === 404) {
          cloudAnnotationDraftUnsupportedRef.current = true;
        }
        if (!cloudAnnotationDraftErrorShownRef.current) {
          message.warning(error?.status === 404
            ? '云端草稿接口不可用，请查看保存详情并联系管理员'
            : '云端同步失败，将自动重试。可在“保存详情”查看原因。');
          cloudAnnotationDraftErrorShownRef.current = true;
        }
        if (error?.status !== 404) {
          cloudAnnotationDraftSchedulerRef.current?.retry(latestCloudAnnotationDraftRef.current || currentDraft, 60000);
        }
        return null;
      })
      .finally(() => {
        const pendingDraft = latestCloudAnnotationDraftRef.current;
        if (!failed && pendingDraft && pendingDraft !== currentDraft && generation === cloudAnnotationDraftGenerationRef.current) {
          cloudAnnotationDraftSchedulerRef.current?.cancel();
          cloudAnnotationDraftInFlightRef.current = runSave(pendingDraft);
          return cloudAnnotationDraftInFlightRef.current;
        }
        cloudAnnotationDraftInFlightRef.current = null;
        // A previous document's request may finish after a new document opens.
        if (pendingDraft && generation !== cloudAnnotationDraftGenerationRef.current) {
          cloudAnnotationDraftSchedulerRef.current?.schedule(pendingDraft, 0);
        }
      });
    };

    cloudAnnotationDraftInFlightRef.current = runSave(draftToSave);
    return cloudAnnotationDraftInFlightRef.current;
  }, []);

  const scheduleCloudAnnotationDraftSave = useCallback((draft) => {
    if (isElectron() || cloudAnnotationDraftUnsupportedRef.current || !draft?.fileInfo?.fingerprint) {
      return;
    }

    latestCloudAnnotationDraftRef.current = draft;
    setCloudAnnotationDraftStatus('saving');

    if (!cloudAnnotationDraftSchedulerRef.current) {
      cloudAnnotationDraftSchedulerRef.current = createBoundedDraftScheduler(persistCloudAnnotationDraft);
    }
    cloudAnnotationDraftSchedulerRef.current.schedule(draft);
  }, [persistCloudAnnotationDraft]);

  useEffect(() => {
    const retry = () => {
      const draft = latestCloudAnnotationDraftRef.current;
      if (draft) persistCloudAnnotationDraft(draft);
    };
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      cloudAnnotationDraftSchedulerRef.current?.cancel();
    };
  }, [persistCloudAnnotationDraft]);

  const discardLatestAnnotationDraft = useCallback(async () => {
    if (isElectron()) {
      return;
    }

    try {
      if (annotationDraftSaveInFlightRef.current) {
        await annotationDraftSaveInFlightRef.current;
      }
      resetAnnotationDraftState();
      await clearLatestAnnotationDraft();
    } catch (error) {
      console.warn('清除标注草稿失败:', error);
    }
  }, [resetAnnotationDraftState]);

  const markAnnotationDraftSaved = useCallback(async () => {
    if (isElectron()) {
      return;
    }

    if (annotationDraftSaveInFlightRef.current) {
      await annotationDraftSaveInFlightRef.current;
    }
    if (latestCloudAnnotationDraftRef.current) {
      const cloudResult = await persistCloudAnnotationDraft(latestCloudAnnotationDraftRef.current);
      // A failed cloud save must retain the recovery checkpoint and its retry.
      if (!cloudResult) return;
    }
    resetAnnotationDraftState();
    try {
      await markLatestAnnotationDraftSaved();
    } catch (error) {
      console.warn('标记标注草稿已保存失败:', error);
    }
  }, [persistCloudAnnotationDraft, resetAnnotationDraftState]);

  const flushAnnotationDraft = useCallback(async ({ emergency = false } = {}) => {
    if (
      isElectron() ||
      !annotationDraftDirtyRef.current ||
      !currentPdfDraftInfoRef.current ||
      !pdfFile
    ) {
      return null;
    }
    localAnnotationDraftPendingSinceRef.current = null;

    const project = getCurrentProjectContext();
    const draft = {
      fileInfo: getCurrentProjectDraftFileInfo(currentPdfDraftInfoRef.current),
      fileName: pdfFileName,
      project,
      annotations,
      batchSequenceState: batchSequenceDraftState,
      currentPage: currentPageForDraftRef.current,
      scale,
      totalPages,
      editSessionId: annotationEditSessionRef.current,
      editRevision: annotationEditRevisionRef.current,
      updatedAt: new Date().toISOString()
    };
    Object.defineProperty(draft, '__pageIndex', { value: annotationPageIndex });
    const dirtyPageVersions = new Map(annotationDraftDirtyPageVersionsRef.current);
    const annotationPages = Array.from(annotationPageIndex.byPage.keys()).sort((left, right) => left - right);
    const fullCheckpointVersion = localAnnotationDraftFullCheckpointVersionRef.current;
    const requiresFullCheckpoint = !localAnnotationDraftInitializedRef.current ||
      localAnnotationDraftCompletedFullVersionRef.current < fullCheckpointVersion;
    draft.checkpoint = requiresFullCheckpoint;
    let localDraft = draft;
    if (!requiresFullCheckpoint) {
      const dirtyPages = new Set(dirtyPageVersions.keys());
      const annotationsByPage = new Map(Array.from(dirtyPages, page => [
        page, getPageAnnotations(annotationPageIndex, page)
      ]));
      const draftMeta = { ...draft };
      delete draftMeta.annotations;
      localDraft = {
        ...draftMeta,
        annotationCount: annotations.length,
        annotationPages,
        annotationPageUpdates: Array.from(annotationsByPage, ([page, pageAnnotations]) => ({
          page,
          annotations: pageAnnotations
        }))
      };
    }
    if (localDraft !== draft) Object.defineProperty(localDraft, '__pageIndex', { value: annotationPageIndex });
    const pendingSave = {
      localDraft,
      dirtyPageVersions,
      isFullCheckpoint: requiresFullCheckpoint,
      fullCheckpointVersion,
      documentGeneration: cloudAnnotationDraftGenerationRef.current
    };
    latestAnnotationDraftRef.current = pendingSave;
    if (emergency) {
      // Browser shutdown does not wait for IndexedDB. Keep one synchronous
      // recovery copy only at lifecycle boundaries, never on every edit.
      saveEmergencyAnnotationDraft(draft);
    }
    scheduleCloudAnnotationDraftSave(draft);

    if (annotationDraftSaveInFlightRef.current) {
      return annotationDraftSaveInFlightRef.current;
    }

    const persistDraft = (saveRequest) => {
      if (saveRequest.documentGeneration === cloudAnnotationDraftGenerationRef.current) {
        draftSaveHealthRef.current.started('local');
      }
      return saveLocalAnnotationDraftOffMainThread(saveRequest.localDraft)
      .then((savedDraft) => {
        if (saveRequest.documentGeneration !== cloudAnnotationDraftGenerationRef.current) return savedDraft;
        if (!savedDraft) throw new Error('本机草稿未返回成功回执');
        draftSaveHealthRef.current.saved('local', saveRequest.localDraft.editRevision);
        annotationDraftSaveErrorShownRef.current = false;
        if (savedDraft) {
          window.__luotuLastLocalDraftSave = { ...savedDraft, completedAt: Date.now() };
          window.__luotuLocalDraftSaveHistory = [
            ...(window.__luotuLocalDraftSaveHistory || []),
            window.__luotuLastLocalDraftSave
          ].slice(-30);
          localAnnotationDraftInitializedRef.current = true;
          if (saveRequest.isFullCheckpoint) {
            localAnnotationDraftCompletedFullVersionRef.current = Math.max(
              localAnnotationDraftCompletedFullVersionRef.current,
              saveRequest.fullCheckpointVersion
            );
          }
          saveRequest.dirtyPageVersions.forEach((version, page) => {
            if (annotationDraftDirtyPageVersionsRef.current.get(page) === version) {
              annotationDraftDirtyPageVersionsRef.current.delete(page);
            }
          });
        }
        return savedDraft;
      })
      .catch((error) => {
        if (saveRequest.documentGeneration !== cloudAnnotationDraftGenerationRef.current) return null;
        draftSaveHealthRef.current.failed('local', error);
        console.error('保存标注草稿失败:', error);
        if (!annotationDraftSaveErrorShownRef.current) {
          message.error('自动保存标注草稿失败，请尽快手动保存 PDF');
          annotationDraftSaveErrorShownRef.current = true;
        }
        return null;
      })
      .finally(() => {
        const pendingDraft = latestAnnotationDraftRef.current;
        if (annotationDraftDirtyRef.current && pendingDraft && pendingDraft !== saveRequest) {
          annotationDraftSaveInFlightRef.current = persistDraft(pendingDraft);
          return annotationDraftSaveInFlightRef.current;
        }
        annotationDraftSaveInFlightRef.current = null;
      });
    };

    annotationDraftSaveInFlightRef.current = persistDraft(pendingSave);

    return annotationDraftSaveInFlightRef.current;
  }, [annotations, annotationPageIndex, batchSequenceDraftState, pdfFile, pdfFileName, scale, scheduleCloudAnnotationDraftSave, totalPages, getCurrentProjectContext, getCurrentProjectDraftFileInfo]);

  const handleRetryDraftSave = useCallback(async () => {
    const generation = cloudAnnotationDraftGenerationRef.current;
    // An explicit retry re-probes an interface that was previously missing.
    cloudAnnotationDraftUnsupportedRef.current = false;
    cloudAnnotationDraftSchedulerRef.current?.cancel();
    await flushAnnotationDraft();
    if (generation !== cloudAnnotationDraftGenerationRef.current) return;
    const draft = latestCloudAnnotationDraftRef.current;
    if (draft) await persistCloudAnnotationDraft(draft);
  }, [flushAnnotationDraft, persistCloudAnnotationDraft]);

  useEffect(() => {
    if (
      isElectron() ||
      !annotationDraftDirtyRef.current ||
      !currentPdfDraftInfoRef.current ||
      !pdfFile
    ) {
      return undefined;
    }

    if (annotationDraftFlushTimerRef.current) {
      clearTimeout(annotationDraftFlushTimerRef.current);
    }

    if (localAnnotationDraftPendingSinceRef.current === null) {
      localAnnotationDraftPendingSinceRef.current = Date.now();
    }
    annotationDraftFlushTimerRef.current = setTimeout(() => {
      annotationDraftFlushTimerRef.current = null;
      flushAnnotationDraft();
    }, Math.max(0, Math.min(2000, 10000 - (Date.now() - localAnnotationDraftPendingSinceRef.current))));

    return () => {
      if (annotationDraftFlushTimerRef.current) {
        clearTimeout(annotationDraftFlushTimerRef.current);
        annotationDraftFlushTimerRef.current = null;
      }
    };
  }, [annotations, batchSequenceDraftState, flushAnnotationDraft, pdfFile, scale]);

  // Every 10 edited pages, force a durable IndexedDB checkpoint and release
  // older undo closures. This bounds long-session memory on 16 GB terminals.
  useEffect(() => {
    if (
      isElectron() ||
      annotationCheckpointPagesRef.current.size < 10 ||
      annotationCheckpointInFlightRef.current ||
      !annotationDraftDirtyRef.current || annotationCheckpointRetryRef.current
    ) return;

    annotationCheckpointInFlightRef.current = true;
    const checkpointPages = new Map(annotationCheckpointPagesRef.current);
    const checkpointGeneration = cloudAnnotationDraftGenerationRef.current;
    // A periodic full manifest repairs any interrupted/missing page shard.
    // Normal two-second saves between checkpoints remain page-delta only.
    localAnnotationDraftFullCheckpointVersionRef.current += 1;
    const requiredCheckpointVersion = localAnnotationDraftFullCheckpointVersionRef.current;
    flushAnnotationDraft()
      .then(savedDraft => {
        if (checkpointGeneration !== cloudAnnotationDraftGenerationRef.current) return;
        if (savedDraft && localAnnotationDraftCompletedFullVersionRef.current >= requiredCheckpointVersion) {
          acknowledgeCheckpointPages(annotationCheckpointPagesRef.current, checkpointPages);
          undoRedoSystem.trimHistory(5);
          window.dispatchEvent(new CustomEvent('luotu-annotation-memory-checkpoint', {
            detail: { currentPage: currentPageForDraftRef.current }
          }));
        } else {
          annotationCheckpointRetryRef.current = setTimeout(() => {
            annotationCheckpointRetryRef.current = null;
            setAnnotationCheckpointRetryNonce(value => value + 1);
          }, 30000);
        }
      })
      .finally(() => {
        if (checkpointGeneration === cloudAnnotationDraftGenerationRef.current) annotationCheckpointInFlightRef.current = false;
      });
  }, [annotations, flushAnnotationDraft, undoRedoSystem, annotationCheckpointRetryNonce]);

  useEffect(() => () => clearTimeout(annotationCheckpointRetryRef.current), []);

  useEffect(() => {
    if (isElectron()) {
      return undefined;
    }

    const flushIfNeeded = (emergency = false) => {
      if (annotationDraftDirtyRef.current) {
        flushAnnotationDraft({ emergency });
      }
    };

    const handleBeforeUnload = (event) => {
      if (!annotationDraftDirtyRef.current) {
        return undefined;
      }

      flushIfNeeded(true);
      event.preventDefault();
      event.returnValue = '';
      return '';
    };

    const handlePageHide = () => {
      flushIfNeeded(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfNeeded(true);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushAnnotationDraft]);


  return {
    currentPdfDraftInfoRef,
    currentPageForDraftRef,
    annotationDraftDirtyRef,
    latestAnnotationDraftRef,
    localAnnotationDraftFullCheckpointVersionRef,
    startupDraftPromptShownRef,
    startupRecoveryHandlersRef,
    pdfDraftSummaryRef,
    cloudRecoveryPrefetchRef,
    recoveryCompletionRef,
    recoveryDialog,
    setRecoveryDialog,
    annotationEditRevisionRef,
    cloudAnnotationDraftGenerationRef,
    latestCloudAnnotationDraftRef,
    setCloudAnnotationDraftStatus,
    draftSaveHealthRef,
    markAnnotationDraftDirty,
    handleBatchSequenceStateChange,
    resetAnnotationDraftState,
    persistCloudAnnotationDraft,
    discardLatestAnnotationDraft,
    markAnnotationDraftSaved,
    flushAnnotationDraft,
    handleRetryDraftSave,
  };
}
