import { useState, useRef, useCallback, useEffect } from "react";
import { normalizeTextRectangleAnnotation, DEFAULT_TEXT_RECTANGLE_FRAME_SIZE } from "../../utils/textRectangleFrame";
import { getAnnotationMovePages, applyAnnotationMovePatches, buildAnnotationMoveTransaction } from "../../utils/annotationMoveTransaction";
import { getAnnotationOrigin, buildOriginCounts, classifyAnnotationEdit, buildPrimitiveChanges } from "../../utils/annotationQuality";
import { buildDirectWeldAdjustmentPlan } from "../../utils/weldAdjustmentDeltaUtils";
import { message } from "antd";

// Own annotation mutation commands, edit debouncing and move history state.
export default function useAnnotationEditing({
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
}) {
  const [newlyAddedAnnotations, setNewlyAddedAnnotations] = useState(new Set());
  
  // 防抖处理：避免频繁更新同一个标注
  const [updateTimeouts, setUpdateTimeouts] = useState(new Map());
  
  const moveUndoRef = useRef({ initial: new Map(), timer: null });
  
  const handleBatchDeleteAnnotations = useCallback((annotationIds) => {
    if (!annotationIds || annotationIds.length === 0) return;
    
    // 计算批量生成的标注数量
    const batchGeneratedCount = annotations.filter(ann => 
      annotationIds.includes(ann.id) && ann.isBatchGenerated
    ).length;
    
    // 保存当前状态用于撤销
    const currentAnnotations = [...annotations];
    
    // 创建撤销命令
    const command = createAnnotationCommand(
      `区域删除标注: ${annotationIds.length}个`,
      () => {
        setAnnotations(prev => prev.filter(a => !annotationIds.includes(a.id)));
        
        // 更新统计数据 - 只统计批量生成的标注被删除
        if (batchGeneratedCount > 0) {
          setWeldStats(prev => ({
            ...prev,
            deleted: prev.deleted + batchGeneratedCount
          }));
        }
      },
      () => {
        // 恢复：这里需要知道被删除的标注的完整信息
        // 简单起见，我们恢复整个 annotations 数组，或者只恢复被删除的部分
        // 由于 createAnnotationCommand 的 undo 逻辑通常是反向操作
        // 如果我们只存储了 IDs，我们在 undo 时无法恢复数据
        // 所以我们需要在 execute 之前捕获被删除的数据
        
        // 修正：在 execute 中并没有传递 deletedAnnotations，所以这里的 undo 逻辑有问题
        // 正确的做法应该是把 deletedAnnotations 传进来
        
        // 由于时间关系，简单的 undo 逻辑：
        // 如果是复杂的区域删除，建议将整个 annotations 状态快照保存
        // 或者在 command 创建时就计算好 deletedAnnotations
        
        // 这里使用全量恢复（性能略差但安全）
        setAnnotations(currentAnnotations);
        
        // 撤销统计
        if (batchGeneratedCount > 0) {
          setWeldStats(prev => ({
            ...prev,
            deleted: prev.deleted - batchGeneratedCount
          }));
        }
      }
    );
    
    undoRedoSystem.executeCommand(command);
  }, [annotations, createAnnotationCommand, undoRedoSystem]);

  const handleAnnotationAdd = useCallback((annotation) => {
    // 更新统计数据 - 只统计在标注模式下手动添加的
    if (annotationMode) {
      setWeldStats(prev => ({
        ...prev,
        manuallyAdded: prev.manuallyAdded + 1
      }));
    }
    
    const latestAutoBatchAnnotation = latestAutoBatchAnnotationRef.current;
    const newAnnotation = normalizeTextRectangleAnnotation({
      ...annotation,
      // 如果标注已经有ID，保持原ID；否则生成新ID
      id: annotation.id || `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: annotation.timestamp || new Date().toISOString(),
      type: 'text', // 固定为文字标注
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
    
    // 使用新的撤销重做系统，添加防自动更新逻辑
    const addCommand = {
      description: `添加标注: ${newAnnotation.text || '无文字'}`,
      execute: () => {
        // Track the dirty page in the same committed state update. Updating
        // the checkpoint ref before React applied this annotation let a fast
        // next-page action save the previous page snapshot and then clear the
        // new page's dirty flag.
        setAnnotations(prev => {
          markAnnotationDraftDirty(newAnnotation.page);
          return [...prev, newAnnotation];
        });
        setNewlyAddedAnnotations(prev => {
          const next = new Set(prev);
          next.add(newAnnotation.id);
          return next;
        });
        // 3秒后从新添加列表中移除，允许后续手动编辑产生撤销记录
        setTimeout(() => {
          setNewlyAddedAnnotations(prev => {
            const newSet = new Set(prev);
            newSet.delete(newAnnotation.id);
            return newSet;
          });
        }, 3000); // 增加到3秒
      },
      undo: () => {
        setAnnotations(prev => {
          markAnnotationDraftDirty(newAnnotation.page);
          return prev.filter(ann => ann.id !== newAnnotation.id);
        });
        
        // 也要从新添加列表中移除
        setNewlyAddedAnnotations(prev => {
          const newSet = new Set(prev);
          newSet.delete(newAnnotation.id);
          return newSet;
        });
      }
    };
    undoRedoSystem.executeCommand(addCommand);
    logAuditEvent('weld_add_manual', {
      count: 1,
      page: newAnnotation.page || currentPage,
      weldText: newAnnotation.text || '',
      manualPages: 1,
      batchRunIds: [newAnnotation.batchRunId].filter(Boolean)
    });
  }, [annotationColor, annotationFrameSize, undoRedoSystem, annotationMode, logAuditEvent, currentPage, markAnnotationDraftDirty]);

  const applyCommittedAnnotationMoves = useCallback(patches => {
    const pages = getAnnotationMovePages(patches, annotationPageIndexRef.current?.byId);
    if (pages.length) markAnnotationDraftDirty(pages);
    setAnnotations(current => applyAnnotationMovePatches(current, patches));
  }, [markAnnotationDraftDirty]);

  const handleAnnotationMoveCommit = useCallback(moves => {
    const { before, after, changedAnnotations } = buildAnnotationMoveTransaction(
      annotationsRef.current, moves, annotation => getAnnotationOrigin(annotation) === 'auto',
      annotationPageIndexRef.current?.byId
    );
    if (!after.size) return;
    undoRedoSystem.executeCommand({
      description: `移动标注 (${after.size}个)`,
      execute: () => applyCommittedAnnotationMoves(after),
      undo: () => applyCommittedAnnotationMoves(before),
    });
    logAuditEvent('weld_edit', {
      count: after.size,
      pages: Array.from(new Set(changedAnnotations.map(annotation => annotation.page).filter(Boolean))),
      editCategory: 'layout',
      changedFields: ['startX', 'startY', 'endX', 'endY'],
      originCounts: buildOriginCounts(changedAnnotations),
    });
  }, [undoRedoSystem.executeCommand, applyCommittedAnnotationMoves, logAuditEvent]);

  const handleAnnotationUpdate = useCallback((annotationId, updates) => {
    markAnnotationDraftDirty();
    // 检查更新类型
    const updateKeys = Object.keys(updates);
    const isMaterialNumberOnlyUpdate = updateKeys.length === 1 && updates.hasOwnProperty('materialNumber');
    
    // 判断是否为纯位置更新（只包含位置字段，不包含其他业务字段）
    const positionKeys = ['startX', 'startY', 'endX', 'endY', 'hasLeaderLine'];
    const hasPositionFields = positionKeys.some(key => updates.hasOwnProperty(key));
    const nonPositionKeys = updateKeys.filter(key => !positionKeys.includes(key));
    const isPositionOnlyUpdate = hasPositionFields && nonPositionKeys.length === 0;
    const scheduleMoveUndoCommand = () => {
      if (moveUndoRef.current.timer) {
        clearTimeout(moveUndoRef.current.timer);
      }

      moveUndoRef.current.timer = setTimeout(() => {
        const initialMap = moveUndoRef.current.initial;
        moveUndoRef.current = { initial: new Map(), timer: null };

        if (!initialMap.size) return;

        const currentById = new Map(annotationsRef.current.map(ann => [ann.id, ann]));
        const before = [];
        const after = [];

        initialMap.forEach((oldAnnotation, id) => {
          const currentAnnotation = currentById.get(id);
          if (!currentAnnotation) return;

          const moved = ['startX', 'startY', 'endX', 'endY', 'hasLeaderLine'].some(
            key => oldAnnotation[key] !== currentAnnotation[key]
          );

          if (moved) {
            before.push(oldAnnotation);
            after.push({ ...currentAnnotation });
          }
        });

        if (!before.length) return;

        logAuditEvent('weld_edit', {
          count: after.length,
          pages: Array.from(new Set(after.map(item => item.page || currentPage).filter(Boolean))),
          editCategory: 'layout',
          changedFields: ['startX', 'startY', 'endX', 'endY', 'hasLeaderLine'],
          originCounts: buildOriginCounts(before)
        });

        const applySnapshots = (snapshots) => {
          const snapshotById = new Map(snapshots.map(item => [item.id, item]));
          setAnnotations(prev => prev.map(ann => (
            snapshotById.has(ann.id) ? { ...ann, ...snapshotById.get(ann.id) } : ann
          )));
        };

        undoRedoSystem.executeCommand({
          description: `移动标注 (${before.length}个)`,
          execute: () => applySnapshots(after),
          undo: () => applySnapshots(before)
        });
      }, 250);
    };
    
    const isNewlyAdded = newlyAddedAnnotations.has(annotationId);
    
    console.log(`🔍 更新类型检查 ${annotationId}:`);
    console.log(`  - 是否为仅材料编号更新: ${isMaterialNumberOnlyUpdate}`);
    console.log(`  - 是否为纯位置更新: ${isPositionOnlyUpdate}`);
    console.log(`  - 包含位置字段: ${hasPositionFields}`);
    console.log(`  - 非位置字段: ${nonPositionKeys.join(', ')}`);
    console.log(`  - 是否为新添加标注: ${isNewlyAdded}`);
    console.log(`  - 更新的字段:`, updateKeys);
    console.log(`  - 更新内容:`, updates);
    
    // 如果只是材料编号更新（没有其他字段），直接应用，不创建撤销记录
    if (isMaterialNumberOnlyUpdate) {
      console.log(`🔄 跳过材料编号自动更新: ${annotationId}`);
      setAnnotations(prev => {
        const newArray = [...prev];
        const index = prev.findIndex(ann => ann.id === annotationId);
        if (index !== -1) {
          newArray[index] = { ...prev[index], ...updates };
        }
        return newArray;
      });
      return;
    }
    
    // 如果是纯位置更新（只有位置字段，拖拽移动），直接应用，不创建撤销记录
    if (isPositionOnlyUpdate) {
      console.log(`🔄 跳过纯位置更新（拖拽移动）: ${annotationId}`);
      setAnnotations(prev => {
        const newArray = [...prev];
        const index = prev.findIndex(ann => ann.id === annotationId);
        if (index !== -1) {
          if (!moveUndoRef.current.initial.has(annotationId)) {
            moveUndoRef.current.initial.set(annotationId, { ...prev[index] });
          }
          console.log(`  - 更新前位置:`, {
            startX: prev[index]?.startX,
            endX: prev[index]?.endX
          });
          newArray[index] = {
            ...prev[index],
            ...updates,
            ...(getAnnotationOrigin(prev[index]) === 'auto' ? { qualityModified: true } : {})
          };
          console.log(`  - 更新后位置:`, {
            startX: newArray[index]?.startX,
            endX: newArray[index]?.endX
          });
        }
        return newArray;
      });
      scheduleMoveUndoCommand();
      return;
    }
    
    // 如果是新添加标注的自动更新（但不包括用户主动编辑）
    // 用户主动编辑会包含 text、color 等业务字段，应该创建撤销记录
    if (isNewlyAdded && nonPositionKeys.length === 0) {
      console.log(`🔄 跳过新添加标注的自动位置更新: ${annotationId}`);
      setAnnotations(prev => {
        const newArray = [...prev];
        const index = prev.findIndex(ann => ann.id === annotationId);
        if (index !== -1) {
          newArray[index] = { ...prev[index], ...updates };
        }
        return newArray;
      });
      return;
    }
    
    // 防抖处理：清除之前的定时器
    const existingTimeout = updateTimeouts.get(annotationId);
    if (existingTimeout) {
      clearTimeout(existingTimeout);
    }
    
    // 使用函数式更新立即执行UI更新，并捕获旧的和新的状态
    let capturedOldAnnotation = null;
    let capturedNewAnnotation = null;
    
    setAnnotations(prev => {
      const newArray = [...prev];
      const index = prev.findIndex(ann => ann.id === annotationId);
      if (index !== -1) {
        capturedOldAnnotation = { ...prev[index] };
        capturedNewAnnotation = {
          ...prev[index],
          ...updates,
          ...(getAnnotationOrigin(prev[index]) === 'auto' ? { qualityModified: true } : {})
        };
        newArray[index] = capturedNewAnnotation;
        
        console.log(`📸 捕获状态快照:`);
        console.log(`  - 旧状态位置:`, {
          startX: capturedOldAnnotation.startX,
          endX: capturedOldAnnotation.endX
        });
        console.log(`  - 新状态位置:`, {
          startX: capturedNewAnnotation.startX,
          endX: capturedNewAnnotation.endX
        });
      }
      return newArray;
    });
    
    // 如果没有找到标注，直接返回
    if (!capturedOldAnnotation || !capturedNewAnnotation) {
      console.error(`❌ 找不到要更新的标注: ${annotationId}`);
      return;
    }
    
    // 设置新的防抖定时器，用于创建撤销记录
    const timeoutId = setTimeout(() => {
      // 只有非位置更新且非纯材料编号更新且是批量生成的标注才计入修改统计
      if (!isPositionOnlyUpdate && !isMaterialNumberOnlyUpdate && capturedOldAnnotation.isBatchGenerated) {
        setWeldStats(prev => ({
          ...prev,
          modified: prev.modified + 1
        }));
      }
      if (!isPositionOnlyUpdate && !isMaterialNumberOnlyUpdate) {
        const editCategory = classifyAnnotationEdit(nonPositionKeys);
        logAuditEvent('weld_edit', {
          count: 1,
          page: capturedNewAnnotation.page || currentPage,
          weldText: capturedNewAnnotation.text || '',
          changedFields: nonPositionKeys,
          editCategory,
          origin: getAnnotationOrigin(capturedOldAnnotation),
          changes: buildPrimitiveChanges(capturedOldAnnotation, capturedNewAnnotation, nonPositionKeys)
        });
      }

      // 创建撤销命令（使用捕获的状态）
      const updateCommand = {
        description: `更新标注: ${capturedOldAnnotation.text || '无文字'}`,
        execute: () => {
          // 重做：应用新的标注状态
          console.log(`🔄 [重做] 应用新状态，位置:`, {
            startX: capturedNewAnnotation.startX,
            endX: capturedNewAnnotation.endX
          });
          setAnnotations(prev => {
            const newArray = [...prev];
            const currentIndex = prev.findIndex(ann => ann.id === annotationId);
            if (currentIndex !== -1) {
              newArray[currentIndex] = capturedNewAnnotation;
            }
            return newArray;
          });
        },
        undo: () => {
          // 撤销：恢复到旧的标注状态
          console.log(`🔄 [撤销] 恢复旧状态，位置:`, {
            startX: capturedOldAnnotation.startX,
            endX: capturedOldAnnotation.endX
          });
          setAnnotations(prev => {
            const newArray = [...prev];
            const currentIndex = prev.findIndex(ann => ann.id === annotationId);
            if (currentIndex !== -1) {
              newArray[currentIndex] = capturedOldAnnotation;
            }
            return newArray;
          });
        }
      };
      
      // ⚠️ 注意：executeCommand 会调用 execute()，但此时状态已经更新过了
      // 这会导致重复更新，但为了保持撤销重做的一致性，我们接受这个小开销
      undoRedoSystem.executeCommand(updateCommand);
      
      // 清除定时器记录
      setUpdateTimeouts(prev => {
        const newMap = new Map(prev);
        newMap.delete(annotationId);
        return newMap;
      });
    }, 300); // 300ms防抖
    
    // 记录新的定时器
    setUpdateTimeouts(prev => new Map(prev).set(annotationId, timeoutId));
  }, [undoRedoSystem, newlyAddedAnnotations, updateTimeouts, logAuditEvent, currentPage]);

  const handleBatchAnnotationUpdates = useCallback((updatesById, description = '批量更新标注') => {
    if (!updatesById || typeof updatesById !== 'object') return;
    const entries = Object.entries(updatesById).filter(([, updates]) => updates && typeof updates === 'object');
    if (entries.length === 0) return;

    markAnnotationDraftDirty();

    const currentAnnotations = annotationsRef.current || [];
    const beforeSnapshots = [];
    const afterSnapshots = [];
    const updateMap = new Map(entries);

    currentAnnotations.forEach(annotation => {
      const updates = updateMap.get(annotation.id);
      if (!updates) return;
      beforeSnapshots.push({ ...annotation });
      afterSnapshots.push({
        ...annotation,
        ...updates,
        ...(getAnnotationOrigin(annotation) === 'auto' ? { qualityModified: true } : {})
      });
    });

    if (beforeSnapshots.length === 0) return;

    const applySnapshots = (snapshots) => {
      const snapshotById = new Map(snapshots.map(item => [item.id, item]));
      setAnnotations(prev => prev.map(annotation => (
        snapshotById.has(annotation.id)
          ? { ...annotation, ...snapshotById.get(annotation.id) }
          : annotation
      )));
    };

    undoRedoSystem.executeCommand({
      description,
      execute: () => applySnapshots(afterSnapshots),
      undo: () => applySnapshots(beforeSnapshots)
    });
    const changedFields = Array.from(new Set(entries.flatMap(([, updates]) => Object.keys(updates))));
    logAuditEvent('weld_edit', {
      count: beforeSnapshots.length,
      pages: Array.from(new Set(beforeSnapshots.map(item => item.page || currentPage).filter(Boolean))),
      changedFields,
      editCategory: classifyAnnotationEdit(changedFields),
      originCounts: buildOriginCounts(beforeSnapshots),
      batch: true,
      description
    });
  }, [markAnnotationDraftDirty, undoRedoSystem, logAuditEvent, currentPage]);

  const handleApplyWeldAdjustment = useCallback((incomingAnnotations) => {
    const currentAnnotations = annotationsRef.current || [];
    const plan = buildDirectWeldAdjustmentPlan(currentAnnotations, incomingAnnotations);
    const updateEntries = Object.entries(plan.updatesById);
    if (!updateEntries.length && !plan.deletedIds.length && !plan.additions.length) return plan;

    markAnnotationDraftDirty();
    const deletedIdSet = new Set(plan.deletedIds);
    const updateMap = new Map(updateEntries);
    const manualAdditions = plan.additions.map(annotation => ({
      ...annotation,
      frameSize: annotation.frameSize ?? (annotationFrameSize || 56.7),
      origin: 'manual',
      qualityCorrection: true,
      qualityModified: false,
      isBatchGenerated: true,
      isUploaded: false
    }));
    const beforeAnnotations = currentAnnotations;
    const afterAnnotations = [
      ...currentAnnotations
        .filter(annotation => !deletedIdSet.has(annotation.id))
        .map(annotation => {
          const updates = updateMap.get(annotation.id);
          return updates ? { ...annotation, ...updates } : annotation;
        }),
      ...manualAdditions
    ];

    undoRedoSystem.executeCommand({
      description: `焊点调整：新增${manualAdditions.length}、删除${plan.deletedIds.length}、改号${updateEntries.length}`,
      execute: () => setAnnotations(afterAnnotations),
      undo: () => setAnnotations(beforeAnnotations)
    });
    setWeldStats(prev => ({
      ...prev,
      manuallyAdded: prev.manuallyAdded + manualAdditions.length,
      deleted: prev.deleted + plan.deletedIds.length,
      modified: prev.modified + updateEntries.length
    }));

    const affectedPages = Array.from(new Set([
      ...manualAdditions.map(item => item.page),
      ...plan.deletedIds.map(id => currentAnnotations.find(item => item.id === id)?.page),
      ...updateEntries.map(([id]) => currentAnnotations.find(item => item.id === id)?.page)
    ].filter(Boolean)));
    if (manualAdditions.length) {
      logAuditEvent('weld_add_manual', {
        count: manualAdditions.length,
        pages: Array.from(new Set(manualAdditions.map(item => item.page).filter(Boolean))),
        source: 'weld_adjustment_manual_insert'
      });
    }
    if (plan.deletedIds.length || updateEntries.length) {
      logAuditEvent('weld_edit', {
        count: plan.deletedIds.length + updateEntries.length,
        pages: affectedPages,
        changedFields: ['text', 'weldData.weldNumber'],
        editCategory: 'content',
        source: 'weld_adjustment_atomic_commit'
      });
    }
    message.success(`焊点调整已应用：新增 ${manualAdditions.length}，删除 ${plan.deletedIds.length}，改号 ${updateEntries.length}`);
    return plan;
  }, [annotationFrameSize, logAuditEvent, markAnnotationDraftDirty, undoRedoSystem]);

  const handleAnnotationDelete = useCallback((annotationId) => {
    // 找到要删除的标注索引和数据
    const annotationIndex = annotations.findIndex(ann => ann.id === annotationId);
    if (annotationIndex === -1) return;
    markAnnotationDraftDirty();
    
    const annotationToDelete = annotations[annotationIndex];
    
    // 判断是否需要统计
    const shouldUpdateStats = annotationToDelete.isBatchGenerated;
    
    // 使用新的撤销重做系统
    const deleteCommand = {
      description: `删除标注: ${annotationToDelete.text || '无文字'}`,
      execute: () => {
        const newAnnotations = annotations.filter(ann => ann.id !== annotationId);
        setAnnotations(newAnnotations);
        
        // 更新统计数据 - 只统计批量生成的标注被删除
        if (shouldUpdateStats) {
          setWeldStats(prev => ({
            ...prev,
            deleted: prev.deleted + 1
          }));
        }
        
        // 从新添加列表中移除（如果存在）
        setNewlyAddedAnnotations(prev => {
          const newSet = new Set(prev);
          newSet.delete(annotationId);
          return newSet;
        });
        
        // 如果删除的标注使用了规则，更新规则的当前序号
        if (annotationToDelete.ruleId) {
          setTimeout(() => {
            updateRuleCurrentNumber(annotationToDelete.ruleId, newAnnotations);
          }, 0);
        }
      },
      undo: () => {
        setAnnotations(prev => {
          const newArray = [...prev];
          newArray.splice(annotationIndex, 0, annotationToDelete);
          return newArray;
        });
        
        // 撤销统计
        if (shouldUpdateStats) {
          setWeldStats(prev => ({
            ...prev,
            deleted: prev.deleted - 1
          }));
        }
        
        // 恢复规则序号（如果需要）
        if (annotationToDelete.ruleId) {
          setTimeout(() => {
            updateRuleCurrentNumber(annotationToDelete.ruleId, [...annotations]);
          }, 0);
        }
      }
    };
    undoRedoSystem.executeCommand(deleteCommand);
    logAuditEvent('weld_delete', {
      count: 1,
      page: annotationToDelete.page || currentPage,
      weldText: annotationToDelete.text || '',
      generatedBy: annotationToDelete.isBatchGenerated ? 'auto' : 'manual'
    });
  }, [annotations, updateRuleCurrentNumber, undoRedoSystem, logAuditEvent, currentPage]);

  // 批量删除所有标注的函数
  // 使用 useRef 来追踪最新的 currentPage，避免闭包陷阱
  const currentPageRef = useRef(currentPage);
  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  const handleClearAllAnnotations = useCallback((options = {}) => {
    if (annotations.length === 0) {
      return;
    }
    
    // 获取最新的 currentPage
    const currentPg = currentPageRef.current;
    
    // 默认scope为删除所有页，如果指定为current则只删除当前页
    const scope = options.scope || 'current';
    
    // 计算要删除的数量，用于描述
    const targetAnnotations = scope === 'all' 
      ? annotations 
      : annotations.filter(a => a.page === currentPg);
    const targetIds = new Set(targetAnnotations.map(annotation => annotation.id));
      
    if (targetAnnotations.length === 0) {
      message.warning('当前页没有标注信息');
      return;
    }
    
    // 计算批量生成的标注数量
    markAnnotationDraftDirty();
    if (scope === 'all' && !options.keepBox) {
      discardLatestAnnotationDraft();
    }
    const batchGeneratedCount = targetAnnotations.filter(ann => ann.isBatchGenerated).length;
    
    // 保存当前状态
    const currentAnnotations = [...annotations];
    const currentRules = [...annotationRules];
    const currentActiveRule = activeAnnotationRule ? { ...activeAnnotationRule } : null;
    
    const scopeDesc = scope === 'all' ? '所有页' : '当前页';
    const actionDesc = options.keepBox ? '清除焊口号' : '删除标注';
    
    // 使用新的撤销重做系统
    const clearCommand = {
      description: `${scopeDesc}${actionDesc} (${targetAnnotations.length}个)`,
      execute: () => {
        // Redo acts on the original targets, regardless of subsequent navigation.
        const executePg = currentPg;
        console.log(`执行删除操作: scope=${scope}, executePg=${executePg}, targetCount=${targetAnnotations.length}`);
        
        // 更新统计数据 - 只统计批量生成的标注
        if (batchGeneratedCount > 0) {
          if (!options.keepBox) {
            setWeldStats(prev => ({
              ...prev,
              deleted: prev.deleted + batchGeneratedCount
            }));
          } else {
            setWeldStats(prev => ({
              ...prev,
              modified: prev.modified + batchGeneratedCount
            }));
          }
        }

        if (options.keepBox) {
          // 仅清除文本，保留框
          setAnnotations(prev => prev.map(ann => {
             // 检查作用域
             if (!targetIds.has(ann.id)) {
               return ann;
             }
             
             // 检查是否为焊口标注（根据属性或类型）
             if (ann.type === 'text') {
               return {
                 ...ann,
                 text: '', // 清空文本
                 materialNumber: '', // 清空材料编号
                 remark: '', // 清空备注
                 ...(getAnnotationOrigin(ann) === 'auto' ? { qualityModified: true } : {}),
                 // 保持位置、颜色、形状等样式不变
               };
             }
             return ann;
          }));
        } else {
          // 删除标注
          if (scope === 'all') {
            setAnnotations([]);
            setNewlyAddedAnnotations(new Set());
          } else {
            // 仅删除当前页
            console.log(`正在删除第 ${executePg} 页的所有标注...`);
            setAnnotations(prev => {
              // 使用 executePg 进行过滤
              const remaining = prev.filter(ann => !targetIds.has(ann.id));
              console.log(`删除前: ${prev.length}, 删除后: ${remaining.length}`);
              return remaining;
            });
            setNewlyAddedAnnotations(prev => {
               const newSet = new Set(prev);
               return newSet;
            });
          }
        }
        
        // 只有在删除所有页或者清除所有页文本时，才重置规则序号
        if (scope === 'all') {
          const resetRules = annotationRules.map(rule => ({
            ...rule,
            currentNumber: rule.startNumber
          }));
          setAnnotationRules(resetRules);
          
          if (activeAnnotationRule) {
            const resetActiveRule = {
              ...activeAnnotationRule,
              currentNumber: activeAnnotationRule.startNumber
            };
            setActiveAnnotationRule(resetActiveRule);
          }
        }
      },
      undo: () => {
        setAnnotations(currentAnnotations);
        setAnnotationRules(currentRules);
        setActiveAnnotationRule(currentActiveRule);
        
        // 撤销统计
        if (batchGeneratedCount > 0) {
          if (!options.keepBox) {
            setWeldStats(prev => ({
              ...prev,
              deleted: prev.deleted - batchGeneratedCount
            }));
          } else {
            setWeldStats(prev => ({
              ...prev,
              modified: prev.modified - batchGeneratedCount
            }));
          }
        }
      }
    };
    undoRedoSystem.executeCommand(clearCommand);
    const affectedPages = Array.from(new Set(targetAnnotations.map(ann => ann.page).filter(Boolean)));
    logAuditEvent(options.keepBox ? 'weld_edit_clear_text' : 'weld_delete_bulk', {
      count: targetAnnotations.length,
      page: scope === 'current' ? currentPg : '',
      affectedPages,
      scope,
      generatedCount: batchGeneratedCount,
      editCategory: 'content',
      changedFields: ['text', 'materialNumber', 'remark'],
      originCounts: buildOriginCounts(targetAnnotations)
    });
  }, [annotations, annotationRules, activeAnnotationRule, undoRedoSystem, logAuditEvent]); // 移除 currentPage 依赖，改为使用 ref

  // 区域删除功能
  const handleAreaDelete = useCallback((rect, page) => {
    if (!rect || annotations.length === 0) {
      return;
    }

    // 计算选择区域的边界
    const minX = Math.min(rect.startX, rect.endX);
    const maxX = Math.max(rect.startX, rect.endX);
    const minY = Math.min(rect.startY, rect.endY);
    const maxY = Math.max(rect.startY, rect.endY);

    // 过滤出在选择区域内的标注
    const annotationsToDelete = annotations.filter(ann => {
      if (ann.page !== page) return false;

      // 计算标注的中心点
      const centerX = (ann.startX + ann.endX) / 2;
      const centerY = (ann.startY + ann.endY) / 2;

      // 检查中心点是否在选择区域内
      return centerX >= minX && centerX <= maxX && centerY >= minY && centerY <= maxY;
    });

    if (annotationsToDelete.length === 0) {
      message.info('选择区域内没有标注');
      return;
    }

    // 根据当前的删除类型执行操作
    markAnnotationDraftDirty();
    if (areaDeleteType === 'text-only') {
      // 仅清除文字逻辑
      const currentAnnotations = [...annotations];
      const targetIds = new Set(annotationsToDelete.map(ann => ann.id));
      
      // 计算批量生成的标注数量
      const batchGeneratedCount = annotationsToDelete.filter(ann => ann.isBatchGenerated).length;
      
      const clearTextCommand = {
        description: `区域清除文字 (${annotationsToDelete.length}个)`,
        execute: () => {
          setAnnotations(prev => prev.map(ann => {
            if (targetIds.has(ann.id) && ann.type === 'text') {
              return {
                ...ann,
                text: '',
                materialNumber: '',
                remark: '',
                ...(getAnnotationOrigin(ann) === 'auto' ? { qualityModified: true } : {}),
              };
            }
            return ann;
          }));
          
          // 统计批量生成的标注被修改
          if (batchGeneratedCount > 0) {
            setWeldStats(prev => ({
              ...prev,
              modified: prev.modified + batchGeneratedCount
            }));
          }
          
          message.success(`已清除 ${annotationsToDelete.length} 个标注的编号、材料编号和备注`);
        },
        undo: () => {
          setAnnotations(currentAnnotations);
          
          // 撤销统计
          if (batchGeneratedCount > 0) {
            setWeldStats(prev => ({
              ...prev,
              modified: prev.modified - batchGeneratedCount
            }));
          }
        }
      };
      undoRedoSystem.executeCommand(clearTextCommand);
      logAuditEvent('weld_edit_clear_text', {
        count: annotationsToDelete.length,
        page,
        scope: 'area',
        generatedCount: batchGeneratedCount,
        editCategory: 'content',
        changedFields: ['text', 'materialNumber', 'remark'],
        originCounts: buildOriginCounts(annotationsToDelete)
      });
    } else {
      // 完全删除逻辑 (默认)
      const currentAnnotations = [...annotations];
      const deletedIds = new Set(annotationsToDelete.map(ann => ann.id));
      
      // 计算批量生成的标注数量
      const batchGeneratedCount = annotationsToDelete.filter(ann => ann.isBatchGenerated).length;
      
      const areaDeleteCommand = {
        description: `区域删除 (${annotationsToDelete.length}个标注)`,
        execute: () => {
          setAnnotations(prev => prev.filter(ann => !deletedIds.has(ann.id)));
          
          // 统计批量生成的标注被删除
          if (batchGeneratedCount > 0) {
            setWeldStats(prev => ({
              ...prev,
              deleted: prev.deleted + batchGeneratedCount
            }));
          }
          
          message.success(`已删除 ${annotationsToDelete.length} 个标注`);
        },
        undo: () => {
          setAnnotations(currentAnnotations);
          
          // 撤销统计
          if (batchGeneratedCount > 0) {
            setWeldStats(prev => ({
              ...prev,
              deleted: prev.deleted - batchGeneratedCount
            }));
          }
        }
      };
      undoRedoSystem.executeCommand(areaDeleteCommand);
      logAuditEvent('weld_delete_bulk', {
        count: annotationsToDelete.length,
        page,
        scope: 'area',
        generatedCount: batchGeneratedCount
      });
    }
  }, [annotations, undoRedoSystem, areaDeleteType, logAuditEvent]);

  // 重做功能

  return {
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
  };
}
