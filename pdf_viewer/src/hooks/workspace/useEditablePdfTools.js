import { readPdfEditableAnnotations } from '../../utils/pdfAnnotationAttachments';
import { replacePdfAnnotationAttachment } from '../../utils/replacePdfAnnotationAttachment';
import { useCallback, useState } from 'react';
import { message } from 'antd';
// Merge and split PDFs while preserving editable annotations.
export default function useEditablePdfTools() {
  const [editableMergeVisible, setEditableMergeVisible] = useState(false);
  const [editableMergeFiles, setEditableMergeFiles] = useState([]);
  const [editableMergeLoading, setEditableMergeLoading] = useState(false);
  const [editableSplitVisible, setEditableSplitVisible] = useState(false);
  const [editableSplitFile, setEditableSplitFile] = useState(null);
  const [editableSplitMode, setEditableSplitMode] = useState('ranges');
  const [editableSplitRanges, setEditableSplitRanges] = useState('');
  const [editableSplitLoading, setEditableSplitLoading] = useState(false);

  const readEditablePdfAnnotations = async (pdfDoc) => {
    return await readPdfEditableAnnotations(pdfDoc, window.PDFLib, window.pako?.inflate) || {annotations: [], version: '1.0'};
  };

  const writeEditablePdfAnnotations = async (pdfDoc, annotationData) => {
    replacePdfAnnotationAttachment(pdfDoc, new TextEncoder().encode(JSON.stringify(annotationData)), window.PDFLib);

    try {
      pdfDoc.setKeywords(['ANNOTATION_DATA:PDF标注查看器:1.0:ATTACHMENT']);
    } catch (error) {
      console.warn('设置合并PDF附件标记失败:', error.message);
    }
  };

  const handleMergeEditablePDF = useCallback(() => {
    setEditableMergeFiles([]);
    setEditableMergeVisible(true);
  }, []);

  const handleMergeEditablePdfFiles = useCallback((event) => {
    const files = Array.from(event.target.files || []).filter(file => /\.pdf$/i.test(file.name));
    setEditableMergeFiles(files);
  }, []);

  const handleRunEditablePdfMerge = useCallback(async () => {
    if (editableMergeFiles.length < 2) {
      message.warning('请至少选择2个可编辑版PDF');
      return;
    }

    setEditableMergeLoading(true);
    message.loading({ content: '正在合并可编辑版PDF...', key: 'mergeEditablePdf' });

    try {
      const { PDFDocument } = window.PDFLib;
      const mergedDoc = await PDFDocument.create();
      const mergedAnnotations = [];
      const summary = [];
      let pageOffset = 0;

      for (const file of editableMergeFiles) {
        const arrayBuffer = await file.arrayBuffer();
        const sourceDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
        const pageCount = sourceDoc.getPageCount();
        const annotationData = await readEditablePdfAnnotations(sourceDoc);
        const sourceAnnotations = Array.isArray(annotationData.annotations) ? annotationData.annotations : [];

        const copiedPages = await mergedDoc.copyPages(sourceDoc, Array.from({ length: pageCount }, (_, index) => index));
        copiedPages.forEach(page => mergedDoc.addPage(page));

        sourceAnnotations.forEach((annotation, index) => {
          const originalPage = Number(annotation.page || 1);
          mergedAnnotations.push({
            ...annotation,
            id: `merged-${Date.now()}-${pageOffset}-${index}-${annotation.id || ''}`,
            page: originalPage + pageOffset,
            sourceFileName: file.name
          });
        });

        summary.push({
          name: file.name,
          pageCount,
          annotationCount: sourceAnnotations.length
        });
        pageOffset += pageCount;
      }

      await writeEditablePdfAnnotations(mergedDoc, {
        annotations: mergedAnnotations,
        timestamp: new Date().toISOString(),
        version: '1.0',
        mergedFrom: summary
      });

      const pdfBytes = await mergedDoc.save({
        useObjectStreams: false,
        updateFieldAppearances: false
      });

      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const link = document.createElement('a');
      const timestamp = new Date().toISOString().replace(/[:T]/g, '').slice(0, 14);
      link.href = URL.createObjectURL(blob);
      link.download = `合并可编辑版-${timestamp}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 100);

      message.success({
        content: `合并完成：${editableMergeFiles.length} 个PDF，${pageOffset} 页，${mergedAnnotations.length} 个可编辑标注`,
        key: 'mergeEditablePdf',
        duration: 5
      });
      setEditableMergeVisible(false);
    } catch (error) {
      console.error('合并可编辑版PDF失败:', error);
      message.error({ content: `合并失败: ${error.message}`, key: 'mergeEditablePdf' });
    } finally {
      setEditableMergeLoading(false);
    }
  }, [editableMergeFiles]);

  const handleSplitEditablePDF = useCallback(() => {
    setEditableSplitFile(null);
    setEditableSplitMode('ranges');
    setEditableSplitRanges('');
    setEditableSplitVisible(true);
  }, []);

  const handleSplitEditablePdfFile = useCallback((event) => {
    const file = Array.from(event.target.files || []).find(item => /\.pdf$/i.test(item.name));
    setEditableSplitFile(file || null);
  }, []);

  const parseEditableSplitRanges = useCallback((text, pageCount) => {
    const segments = String(text || '')
      .split(/[,，;\n]+/)
      .map(item => item.trim())
      .filter(Boolean);

    if (segments.length === 0) {
      throw new Error('请填写页码范围，例如：1-5,6-10,11');
    }

    return segments.map(segment => {
      const match = segment.match(/^(\d+)(?:\s*[-~到]\s*(\d+))?$/);
      if (!match) {
        throw new Error(`页码范围格式不正确：${segment}`);
      }
      const start = Number(match[1]);
      const end = Number(match[2] || match[1]);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start || end > pageCount) {
        throw new Error(`页码范围超出PDF页数：${segment}`);
      }
      return {
        label: start === end ? `${start}` : `${start}-${end}`,
        start,
        end
      };
    });
  }, []);

  const downloadEditablePdfBlob = useCallback((bytes, fileName) => {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 100);
  }, []);

  const handleRunEditablePdfSplit = useCallback(async () => {
    if (!editableSplitFile) {
      message.warning('请选择一份可编辑版PDF');
      return;
    }

    setEditableSplitLoading(true);
    message.loading({ content: '正在拆分可编辑版PDF...', key: 'splitEditablePdf' });

    try {
      const { PDFDocument } = window.PDFLib;
      const arrayBuffer = await editableSplitFile.arrayBuffer();
      const sourceDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
      const pageCount = sourceDoc.getPageCount();
      const annotationData = await readEditablePdfAnnotations(sourceDoc);
      const sourceAnnotations = Array.isArray(annotationData.annotations) ? annotationData.annotations : [];
      const ranges = editableSplitMode === 'single'
        ? Array.from({ length: pageCount }, (_, index) => ({ label: `${index + 1}`, start: index + 1, end: index + 1 }))
        : parseEditableSplitRanges(editableSplitRanges, pageCount);
      const baseName = editableSplitFile.name.replace(/\.pdf$/i, '') || '可编辑版PDF';
      let outputCount = 0;
      let annotationCount = 0;

      for (const range of ranges) {
        const splitDoc = await PDFDocument.create();
        const pageIndexes = Array.from(
          { length: range.end - range.start + 1 },
          (_, index) => range.start - 1 + index
        );
        const copiedPages = await splitDoc.copyPages(sourceDoc, pageIndexes);
        copiedPages.forEach(page => splitDoc.addPage(page));

        const splitAnnotations = sourceAnnotations
          .filter(annotation => {
            const page = Number(annotation.page || 1);
            return page >= range.start && page <= range.end;
          })
          .map((annotation, index) => ({
            ...annotation,
            id: `split-${Date.now()}-${range.start}-${index}-${annotation.id || ''}`,
            page: Number(annotation.page || 1) - range.start + 1,
            sourceFileName: editableSplitFile.name,
            sourcePage: Number(annotation.page || 1)
          }));

        annotationCount += splitAnnotations.length;
        await writeEditablePdfAnnotations(splitDoc, {
          annotations: splitAnnotations,
          timestamp: new Date().toISOString(),
          version: '1.0',
          splitFrom: {
            name: editableSplitFile.name,
            pageRange: range.label,
            sourcePageCount: pageCount
          }
        });

        const pdfBytes = await splitDoc.save({
          useObjectStreams: false,
          updateFieldAppearances: false
        });
        downloadEditablePdfBlob(pdfBytes, `${baseName}-第${range.label}页-可编辑版.pdf`);
        outputCount += 1;
      }

      message.success({
        content: `拆分完成：导出 ${outputCount} 份PDF，保留 ${annotationCount} 个可编辑标注`,
        key: 'splitEditablePdf',
        duration: 5
      });
      setEditableSplitVisible(false);
    } catch (error) {
      console.error('拆分可编辑版PDF失败:', error);
      message.error({ content: `拆分失败: ${error.message}`, key: 'splitEditablePdf' });
    } finally {
      setEditableSplitLoading(false);
    }
  }, [editableSplitFile, editableSplitMode, editableSplitRanges, parseEditableSplitRanges, downloadEditablePdfBlob]);

  return {
    editableMergeVisible,
    setEditableMergeVisible,
    editableMergeFiles,
    setEditableMergeFiles,
    editableMergeLoading,
    setEditableMergeLoading,
    editableSplitVisible,
    setEditableSplitVisible,
    editableSplitFile,
    setEditableSplitFile,
    editableSplitMode,
    setEditableSplitMode,
    editableSplitRanges,
    setEditableSplitRanges,
    editableSplitLoading,
    setEditableSplitLoading,
    handleMergeEditablePDF,
    handleMergeEditablePdfFiles,
    handleRunEditablePdfMerge,
    handleSplitEditablePDF,
    handleSplitEditablePdfFile,
    handleRunEditablePdfSplit,
  };
}
