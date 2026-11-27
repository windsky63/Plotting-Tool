import { useCallback } from 'react';
import { message, Modal } from 'antd';
import { summarizeConfirmedWeldLabels } from '../../utils/weldAiFusion';
import weldAiService from '../../services/weldAiService';

// Confirm, submit and export weld AI training samples.
export default function useWeldAiTraining({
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
}) {
  const getSavedTrainingPipelineNumbersByPage = useCallback(() => {
    const result = {};
    const pages = Array.from(new Set((annotations || [])
      .map(annotation => Number(annotation?.page || 1))
      .filter(Number.isFinite)));
    pages.forEach(page => {
      const pageData = pageCache.getPageData(page) ||
        pageRecognitionData?.[page]?.data || pageRecognitionData?.[page] || {};
      const rawPipeline = pageData?.pipelineNumber || pageData?.pipeline?.text ||
        pageData?.pipeline ||
        pageData?.materials?.find(item => item?.pipelineNumber)?.pipelineNumber || '';
      if (!rawPipeline || typeof rawPipeline === 'object') return;
      result[page] = {
        pipelineNumber: rawPipeline,
        pipelineNumberRaw: pageData?.pipelineNumberRaw || rawPipeline,
        pipelineNumberSource: pageData?.pipelineNumberSource || (
          pageData?.pipelineSource ? 'inferred' : 'business_data'
        ),
        pipelineSource: pageData?.pipelineSource || ''
      };
    });
    return result;
  }, [annotations, pageCache, pageRecognitionData]);

  const handleConfirmWeldAiTrainingSample = useCallback(() => {
    if (!pdfFile || !pdfDocumentForBatchSizing) {
      message.warning('请先打开PDF并等待页面加载完成');
      return;
    }
    if (!annotations.length) {
      message.warning('当前没有可确认的焊口标注');
      return;
    }
    const pipelineNumberByPage = getSavedTrainingPipelineNumbersByPage();
    const trainingSummary = summarizeConfirmedWeldLabels(annotations, { pipelineNumberByPage });
    if (!trainingSummary.validCount) {
      message.warning('没有可提交的有效引线焊点；请确认焊口标注带有连接管道的引线');
      return;
    }
    const rejectedPages = Array.from(new Set(trainingSummary.rejected.map(item => item.page))).sort((a, b) => a - b);
    const project = getCurrentProjectContext();
    const isShenyuan = usesPageScopedMaterials(project) || /申远/i.test(String(pdfFileName || pdfFile?.name || ''));
    Modal.confirm({
      title: '确认提交焊点训练样本',
      width: 560,
      content: (
        <div>
          <p>训练位置取引线远离标注圈、连接管道的一端，不读取标注圈位置。</p>
          <p>
            本次可提交 {trainingSummary.validCount} 个引线焊点：编号 {trainingSummary.numberedCount} 个，
            接头形式 {trainingSummary.jointTypeCount} 个，管线号 {trainingSummary.pipelineCount} 个，
            四要素齐全 {trainingSummary.fullyQualifiedCount} 个。
          </p>
          {trainingSummary.pipelineCount < trainingSummary.validCount && (
            <p style={{ color: '#fa8c16' }}>
              有 {trainingSummary.validCount - trainingSummary.pipelineCount} 个焊点缺少可确认管线号
              {trainingSummary.missingPipelinePages.length
                ? `（页码：${trainingSummary.missingPipelinePages.join('、')}）`
                : ''}；这些标签不会猜测管线号，请先在右侧标注信息中补充后再提交。
            </p>
          )}
          {trainingSummary.rejected.length > 0 && (
            <p style={{ color: '#fa8c16' }}>
              另有 {trainingSummary.rejected.length} 个标注因无引线或端点不明确而跳过
              {rejectedPages.length ? `（页码：${rejectedPages.join('、')}）` : ''}。
            </p>
          )}
          <p>首次验收请先“导出训练包”，抽查 audit 目录中的20页端点图。</p>
          <p>只有本次点击确认的数据会进入训练样本；草稿、普通保存和导出不会自动提交。</p>
          {!isShenyuan && (
            <p style={{ color: '#fa8c16' }}>当前文件将按当前项目名称归档为通用训练样本，请确认图纸类型。</p>
          )}
        </div>
      ),
      okText: '确认并提交',
      cancelText: '取消',
      onOk: async () => {
        setWeldAiSampleSubmitting(true);
        message.loading({ content: '正在准备并提交焊点训练样本...', key: 'weldAiSample', duration: 0 });
        try {
          const result = await weldAiService.submitConfirmedAnnotations({
            pdfDocument: pdfDocumentForBatchSizing,
            pdfFile,
            annotations,
            pipelineNumberByPage,
            projectName: project.projectName,
            onProgress: (current, total, step) => message.loading({
              content: `${step}（${current}/${total}）`,
              key: 'weldAiSample',
              duration: 0
            })
          });
          if (result.queued > 0) {
            const firstReason = result.queueReasons?.[0]?.reason || '远端未确认接收';
            const content = result.uploaded > 0
              ? `远端仅接收 ${result.uploaded} 页；其余 ${result.queued} 页仅保存到本机待传队列：${firstReason}`
              : `远端未接收样本。${result.queued} 页仅保存到本机待传队列：${firstReason}`;
            console.warn('[WeldAI] 本次训练样本未完全上传', {
              uploaded: result.uploaded,
              queued: result.queued,
              queueReasons: result.queueReasons || []
            });
            message.warning({
              content,
              key: 'weldAiSample',
              duration: 10
            });
          } else {
            message.success({
              content: `训练样本已上传：${result.pages}页、${result.labels}个焊点；编号${result.numberedLabels}个、接头${result.jointTypeLabels}个、管线号${result.pipelineLabels}个、四要素齐全${result.fullyQualifiedLabels}个`,
              key: 'weldAiSample',
              duration: 6
            });
          }
        } catch (error) {
          console.error('确认焊点训练样本失败', error);
          if (error.sampleState === 'accepted') {
            message.warning({
              content: `远端已接收样本，但仍在保存；回执已保留，稍后会继续查询：${error.message}`,
              key: 'weldAiSample',
              duration: 10
            });
          } else if (error.sampleState === 'pending_local') {
            message.warning({
              content: `上传未完成，样本已保存在本机等待重试：${error.message}`,
              key: 'weldAiSample',
              duration: 10
            });
          } else {
            message.error({
              content: `训练样本确认失败：${error.message}`,
              key: 'weldAiSample',
              duration: 8
            });
          }
        } finally {
          setWeldAiSampleSubmitting(false);
        }
      }
    });
  }, [
    annotations,
    getSavedTrainingPipelineNumbersByPage,
    getCurrentProjectContext,
    pdfDocumentForBatchSizing,
    pdfFile,
    pdfFileName
  ]);

  const handleExportWeldAiTrainingSample = useCallback(async () => {
    if (!pdfFile || !pdfDocumentForBatchSizing) {
      message.warning('请先打开PDF并等待页面加载完成');
      return;
    }
    if (!annotations.length) {
      message.warning('当前没有可导出的焊口标注');
      return;
    }
    setWeldAiSampleExporting(true);
    message.loading({ content: '正在准备焊点训练包...', key: 'weldAiExport', duration: 0 });
    try {
      const project = getCurrentProjectContext();
      const pipelineNumberByPage = getSavedTrainingPipelineNumbersByPage();
      const result = await weldAiService.exportConfirmedAnnotations({
        pdfDocument: pdfDocumentForBatchSizing,
        pdfFile,
        annotations,
        pipelineNumberByPage,
        projectName: project.projectName,
        onProgress: (current, total, step) => message.loading({
          content: `${step}（${current}/${total}）`,
          key: 'weldAiExport',
          duration: 0
        })
      });
      const baseName = String(pdfFileName || pdfFile?.name || '焊点训练样本').replace(/\.pdf$/i, '');
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${baseName}-焊点AI训练包.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      message.success({
        content: `训练包已导出：${result.pages}页、${result.labels}个焊点；编号${result.numberedLabels}个、接头${result.jointTypeLabels}个、管线号${result.pipelineLabels}个、四要素齐全${result.fullyQualifiedLabels}个，含${result.auditPages || 0}页审计图`,
        key: 'weldAiExport',
        duration: 5
      });
    } catch (error) {
      console.error('导出焊点训练包失败', error);
      message.error({ content: `训练包导出失败：${error.message}`, key: 'weldAiExport' });
    } finally {
      setWeldAiSampleExporting(false);
    }
  }, [annotations, getCurrentProjectContext, getSavedTrainingPipelineNumbersByPage, pdfDocumentForBatchSizing, pdfFile, pdfFileName]);

  // 导出带标注的PDF功能

  return {
    handleConfirmWeldAiTrainingSample,
    handleExportWeldAiTrainingSample,
  };
}
