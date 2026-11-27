import { useRef } from "react";
import { message, Modal } from "antd";
import { isElectron } from "../../utils/platformDetect";
import { fileAdapter } from "../../adapters/fileAdapter";
import { createAnnotatedPdfExporter } from "../../services/pdf/createAnnotatedPdfExporter";
import { publishPdfExportProgress, getPdfExportProgress } from "../../utils/pdfExportProgress";
import { prepareExportDraft } from "../../utils/exportDraftCheckpoint";

// Coordinate save locking, draft checkpoints and annotated/editable PDF exports.
export default function usePdfSaveExport({
  documentState,
  draftPersistence,
  annotations,
  MAX_RESIDENT_PDF_BUFFER_BYTES,
  logLayoutQualityFinalization,
  logAnnotationSnapshot,
  annotationFrameSize,
}) {
  const {
    pdfFilePath,
    pdfFile,
    pdfFileName,
    setPdfArrayBuffer,
    setPdfFilePath,
    setPdfFileName,
    pdfArrayBuffer,
    totalPages,
    pdfOpenRequestRef,
  } = documentState;
  const {
    markAnnotationDraftDirty,
    flushAnnotationDraft,
    markAnnotationDraftSaved,
    latestCloudAnnotationDraftRef,
    persistCloudAnnotationDraft,
    currentPdfDraftInfoRef,
  } = draftPersistence;
  const pdfSaveInProgressRef = useRef(false);
  const handleQuickSave = async () => {
    if (pdfSaveInProgressRef.current) {
      message.info('有保存正在进行，请稍后重试');
      return;
    }
    console.log('🔍 保存检查 - pdfFilePath:', pdfFilePath);
    console.log('🔍 保存检查 - annotations长度:', annotations.length);
    console.log('🌐 运行环境:', isElectron() ? 'Electron' : 'Web');
    
    // Electron 环境：需要文件路径
    if (isElectron() && !pdfFilePath) {
      console.warn('⚠️ 文件路径不可用，无法保存到原文件');
      message.warning('文件路径不可用。请恢复删除的打开文件或使用Ctrl+O重新打开PDF。');
      return;
    }

    // Web 环境：不需要文件路径，直接下载
    if (!isElectron() && !pdfFile) {
      message.warning('请先打开PDF文件');
      return;
    }

    if (annotations.length === 0) {
      Modal.confirm({
        title: '没有标注数据',
        content: '当前没有标注数据。是否仍要保存？这将清除PDF中已存储的所有标注记录。',
        okText: '确认保存',
        cancelText: '取消',
        onOk: () => handleAutoSaveToOriginalFile(),
      });
      return;
    }

    await handleAutoSaveToOriginalFile();
  };

  // 自动保存到原文件
  const handleAutoSaveToOriginalFile = async () => {
    // Acquire synchronously before any async work, including the draft flush.
    // A ref also protects against repeated shortcuts before React rerenders.
    if (pdfSaveInProgressRef.current) {
      message.info('有保存正在进行，请稍后重试');
      return;
    }
    pdfSaveInProgressRef.current = true;
    try {
      if (!isElectron()) {
        markAnnotationDraftDirty();
        await flushAnnotationDraft({ emergency: true });
      }
      const t0 = performance.now();
      message.loading({ content: '正在保存PDF...', key: 'quickSave' });

      // 🚀 性能优化：生成带标注的PDF字节数据（不包含图像标注，但保存元数据以便继续编辑）
      const pdfBytes = await generateAnnotatedPDFBytes(false, true);
      const t1 = performance.now();
      console.log(`✅ PDF生成完成，耗时: ${(t1 - t0).toFixed(2)}ms`);

      // 使用文件适配器保存文件（自动适配 Electron 和 Web 环境）
      // Web 模式使用原文件名（不加 -标注版 后缀），便于用户直接替换原文件
      const defaultFileName = pdfFileName ? `${pdfFileName}.pdf` : '标注版.pdf';
      const result = await fileAdapter.savePDF(pdfBytes, isElectron() ? pdfFilePath : defaultFileName);
      
      const t2 = performance.now();
      console.log(`✅ 文件保存完成，耗时: ${(t2 - t1).toFixed(2)}ms`);
      
      console.log('保存结果:', result);
      if (result.success) {
        // 🚀 性能优化：直接使用刚生成的pdfBytes更新缓存，避免重新读取文件
        // 这样可以节省大量时间（特别是大文件）
        if (!(pdfBytes instanceof Blob) && pdfBytes.byteLength <= MAX_RESIDENT_PDF_BUFFER_BYTES) {
          setPdfArrayBuffer(pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength));
          console.log('✅ 已更新PDF缓存（使用生成的数据，无需重新读取）');
        } else {
          // 保持与打开大文件时相同的策略：标注状态是后续保存的事实来源，
          // 不为大输出再永久保留一份完整连续 ArrayBuffer。
          setPdfArrayBuffer(null);
          console.log('♻️ 保存结果超过64MB，不保留常驻PDF副本:', {
            sizeMB: ((pdfBytes.size ?? pdfBytes.byteLength) / 1024 / 1024).toFixed(2)
          });
        }
        window.__luotuPdfResidentBufferInfo = {
          fileBytes: Number(pdfBytes.size ?? pdfBytes.byteLength ?? 0),
          retainedArrayBufferBytes: pdfBytes.byteLength <= MAX_RESIDENT_PDF_BUFFER_BYTES
            ? Number(pdfBytes.byteLength) : 0,
          largeFileOnDemand: pdfBytes instanceof Blob || pdfBytes.byteLength > MAX_RESIDENT_PDF_BUFFER_BYTES,
          recordedAt: Date.now()
        };
        
        // 更新文件路径（Electron 环境）
        if (result.savedPath && isElectron()) {
          setPdfFilePath(result.savedPath);
          // 更新文件名显示
          const newFileName = result.savedPath.split(/[\\\/]/).pop().replace(/\.pdf$/i, '');
          setPdfFileName(newFileName);
        }
        
        const t3 = performance.now();
        console.log(`🎉 保存完成，总耗时: ${(t3 - t0).toFixed(2)}ms`);

        if (isElectron() || result.saveMethod === 'original' || result.saveMethod === 'save-as') {
          await markAnnotationDraftSaved();
        } else if (latestCloudAnnotationDraftRef.current) {
          // Download completion is invisible to the page. Keep recovery data.
          persistCloudAnnotationDraft(latestCloudAnnotationDraftRef.current);
        }
        logLayoutQualityFinalization('quick_save');
        logAnnotationSnapshot('quick_save');
        let successMessage;
        if (isElectron()) {
          successMessage = result.wasSavedAs ? result.message : '已成功保存到原文件';
        } else if (result.saveMethod === 'original') {
          successMessage = result.message || '已成功保存到原文件';
        } else if (result.saveMethod === 'save-as') {
          successMessage = result.message || `文件已保存: ${defaultFileName}`;
        } else {
          successMessage = `文件已下载：${result.savedPath || defaultFileName}，请用下载的文件替换原文件`;
        }
        
        if (!isElectron() && result.saveMethod === 'download') {
          successMessage = '已发起下载，请检查下载列表。恢复草稿已保留。';
        }
        message.success({ content: successMessage, key: 'quickSave' });
      } else {
        throw new Error(result.error || '保存失败');
      }
    } catch (error) {
      console.error('保存文件失败:', error);
      message.error({ content: `保存失败: ${error.message}`, key: 'quickSave' });
    } finally {
      pdfSaveInProgressRef.current = false;
    }
  };

  // 焊口标注处理

  // Capture the current document and annotations for save/export operations.
  const { generateAnnotatedPDFBytes } = createAnnotatedPdfExporter({
    annotationFrameSize, pdfArrayBuffer, pdfFile, annotations, currentPdfDraftInfoRef
  });


  const handleExportPDF = async (requestedMode = 'both') => {
    const exportMode = requestedMode === 'editable' ? 'editable' : 'both';
    const includeAnnotatedVersion = exportMode === 'both';
    if (window.__pdfExportInProgress) {
      message.info('PDF 正在导出，请等待当前任务完成');
      return;
    }
    if (!pdfFile) {
      message.warning('请先打开PDF文件');
      return;
    }

    if (annotations.length === 0) {
      message.warning('没有标注数据可导出');
      return;
    }

    window.__pdfExportInProgress = true;
    window.__lastPdfExportSelection = {
      mode: exportMode,
      startedAt: new Date().toISOString(),
      sourceBytes: Number(pdfFile?.size || pdfArrayBuffer?.byteLength || 0),
      pages: Number(totalPages || 0),
      annotations: annotations.length
    };
    window.dispatchEvent(new CustomEvent('pdf-export-state', { detail: { active: true } }));
    publishPdfExportProgress({
      start: true,
      percent: 0,
      status: includeAnnotatedVersion ? '正在准备导出可编辑版与标注版 PDF' : '正在准备导出可编辑版 PDF'
    });
    const exportReporter = kind => detail => {
      window.__lastPdfExportStage = { ...detail, kind, time: new Date().toISOString() };
      publishPdfExportProgress(getPdfExportProgress({ ...detail, kind }));
    };
    try {
      const t0 = performance.now();
      if (!isElectron()) {
        markAnnotationDraftDirty();
        const openingRequest = pdfOpenRequestRef.current;
        await prepareExportDraft(() => flushAnnotationDraft({ emergency: true }), {
          onStatus: status => publishPdfExportProgress({ percent: 0, status }),
          onWarning: content => {
            message.warning({ content, duration: 8 });
            publishPdfExportProgress({ draftWarning: '导出前草稿备份未确认，请确认下载完成后再关闭页面。' });
          },
          onDiagnostic: detail => {
            window.__lastPdfExportDraftCheckpoint = detail;
            console.info('[导出前草稿备份]', detail);
          },
        });
        if (openingRequest !== pdfOpenRequestRef.current) throw new Error('图纸已切换，请重新导出');
      }
      await new Promise(resolve => setTimeout(resolve, 0));
      
      // 生成基础文件名
      let baseFileName = pdfFileName || '标注文档';
      
      // 生成时间戳（格式：YYYYMMDD-HHMMSS）
      const now = new Date();
      const timestamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
      
      // 🚀 性能优化：先生成可编辑版（更快，因为不需要渲染Canvas）
      console.log('📎 开始生成可编辑版PDF...');
      const t1 = performance.now();
      let editablePdfBytes = await generateAnnotatedPDFBytes(false, true, exportReporter('editable'));
      const t2 = performance.now();
      console.log(`✅ 可编辑版PDF生成完成，耗时: ${(t2 - t1).toFixed(2)}ms`);
      
      let editableBlob = new Blob([editablePdfBytes], { type: 'application/pdf' });
      
      // 下载可编辑版PDF
      const editableLink = document.createElement('a');
      const editableUrl = URL.createObjectURL(editableBlob);
      editableLink.href = editableUrl;
      editableLink.download = `${baseFileName}-可编辑版-${timestamp}.pdf`;
      editableLink.click();
      
      // Wait for the browser to accept the download, then remove every strong
      // reference before starting the much heavier annotated export.
      await new Promise(resolve => setTimeout(resolve, 150));
      setTimeout(() => URL.revokeObjectURL(editableUrl), 60000);
      editableLink.remove();
      editablePdfBytes = null;
      editableBlob = null;
      await new Promise(resolve => setTimeout(resolve, 0));

      if (!includeAnnotatedVersion) {
        const t3 = performance.now();
        console.log(`🎉 可编辑版PDF导出完成，总耗时: ${(t3 - t0).toFixed(2)}ms`);
        if (latestCloudAnnotationDraftRef.current) persistCloudAnnotationDraft(latestCloudAnnotationDraftRef.current);
        logLayoutQualityFinalization('pdf_export');
        logAnnotationSnapshot('pdf_export');
        publishPdfExportProgress({
          percent: 100,
          done: true,
          status: '已发起可编辑版 PDF 下载，请检查下载列表。'
        });
        message.success({
          content: '已发起可编辑版 PDF 下载，请检查下载列表。',
          key: 'exportPdf',
          duration: 5
        });
        return;
      }
      
      // 第一份：生成标注版PDF（包含图像标注，但不保存元数据以避免重复）
      console.log('📄 开始生成标注版PDF...');
      
      const t3 = performance.now();
      let annotatedOutput = await generateAnnotatedPDFBytes(true, false, exportReporter('annotated'), 'blob');
      const t4 = performance.now();
      console.log(`✅ 标注版PDF生成完成，耗时: ${(t4 - t3).toFixed(2)}ms`);
      
      let annotatedBlob = annotatedOutput instanceof Blob
        ? annotatedOutput : new Blob([annotatedOutput], { type: 'application/pdf' });
      annotatedOutput = null;
      
      // 下载标注版PDF
      const annotatedLink = document.createElement('a');
      annotatedLink.href = URL.createObjectURL(annotatedBlob);
      annotatedBlob = null;
      annotatedLink.download = `${baseFileName}-标注版-${timestamp}.pdf`;
      
      // 延迟一下，避免两个下载同时触发
      publishPdfExportProgress({ percent: 99, status: '正在交给浏览器下载' });
      await new Promise(resolve => setTimeout(resolve, 100));
      annotatedLink.click();
      setTimeout(() => {
        URL.revokeObjectURL(annotatedLink.href);
        annotatedLink.remove();
      }, 60000);
      
      const t5 = performance.now();
      console.log(`🎉 所有PDF导出完成，总耗时: ${(t5 - t0).toFixed(2)}ms`);
      
      if (latestCloudAnnotationDraftRef.current) persistCloudAnnotationDraft(latestCloudAnnotationDraftRef.current);
      logLayoutQualityFinalization('pdf_export');
      logAnnotationSnapshot('pdf_export');
      publishPdfExportProgress({ percent: 100, done: true, status: '已发起两份 PDF 下载，请检查下载列表。' });
      message.success({ 
        content: '已发起两份 PDF 下载，请检查下载列表。',
        key: 'exportPdf',
        duration: 5
      });
    } catch (error) {
      console.error('导出PDF失败:', error);
      window.__lastPdfExportFailure = {
        ...window.__lastPdfExportStage,
        message: error.message,
        stack: error.stack,
        time: new Date().toISOString(),
      };
      console.error('[PDF导出失败阶段]', window.__lastPdfExportFailure);
      publishPdfExportProgress({ error: true, status: `导出失败：${error.message}` });
      message.error({ content: `导出PDF失败: ${error.message}`, key: 'exportPdf' });
    } finally {
      window.__pdfExportInProgress = false;
      window.dispatchEvent(new CustomEvent('pdf-export-state', { detail: { active: false } }));
    }
  };

  return {
    handleQuickSave,
    handleAutoSaveToOriginalFile,
    handleExportPDF,
  };
}
