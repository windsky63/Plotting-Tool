import { message } from 'antd';
import { exportWeldTableFromTemplate } from '../../utils/weldTableTemplateExport';
// Prepare material numbers and export annotation spreadsheets.
export default function useAnnotationExcelExport({
  getCurrentProjectContext,
  annotations,
  totalPages,
  getCurrentProjectFileNamePart,
  pdfFileName,
  pageCache,
  pageRecognitionData,
  XLSX,
}) {
  const processAllMaterialNumbers = (annotations) => {
    const processedAnnotations = [...annotations];
    
    for (let i = 0; i < processedAnnotations.length; i++) {
      const currentMaterial = processedAnnotations[i].materialNumber;
      
      if (!currentMaterial || typeof currentMaterial !== 'string') {
        continue;
      }
      
      // 如果是第一行，直接保留
      if (i === 0) {
        continue;
      }
      
      // 获取上一行的材料编号
      const previousMaterial = processedAnnotations[i - 1].materialNumber;
      
      if (!previousMaterial || typeof previousMaterial !== 'string') {
        continue;
      }
      
      // 提取上一行材料编号的结尾数字
      const previousMatch = previousMaterial.match(/(\d+)$/); // 匹配结尾的数字
      
      if (!previousMatch) {
        continue;
      }
      
    const previousEndNumber = previousMatch[1];
    
    // 检查当前行材料编号是否以相同数字开头
    // 支持两种格式：1) 数字-其他内容  2) 单独的数字
    const currentMatch = currentMaterial.match(/^(\d+)(?:-(.+))?$/);
    
    if (currentMatch) {
      const [, startNumber, rest] = currentMatch;
      
      // 如果当前行的起始数字与上一行的结尾数字相同，替换为G
      if (startNumber === previousEndNumber) {
        // 如果有后缀内容，保留后缀；如果只是单独数字，只显示G
        processedAnnotations[i].materialNumber = rest ? `G-${rest}` : 'G';
      }
    }
    }
    
    return processedAnnotations;
  };

  // 标注形状名称映射
  const getBorderShapeName = (borderShape) => {
    switch (borderShape) {
      case 'none':
        return '无边框';
      case 'circle':
        return 'S';
      case 'split-circle':
        return 'S';
      case 'diamond':
        return 'F';
      case 'field-weld':
        return '现场焊缝';
      case 'shop-weld':
        return '车间焊缝';
      case 'pipe-tag':
        return '管段框';
      default:
        return '无边框';
    }
  };

  const handleExportExcel = async () => {
    const projectContext = getCurrentProjectContext();
    const isShenyuanProject = projectContext.projectName.includes('申远');
    if (annotations.length === 0 && !isShenyuanProject) {
      message.warning('没有标注数据可导出');
      return;
    }
    if (isShenyuanProject && totalPages <= 0) {
      message.warning('请先打开需要导出的PDF文件');
      return;
    }

    const processedAnnotations = processAllMaterialNumbers(annotations);

    // 生成文件名
    let fileName = '焊口表';
    const projectFileNamePart = getCurrentProjectFileNamePart();
    if (projectFileNamePart) {
      fileName += `-${projectFileNamePart}`;
    }
    // 如果有PDF文件名，则添加到文件名中
    if (pdfFileName) {
      fileName += `-${pdfFileName}`;
    }
    fileName += '.xlsx';

    // “申远”项目使用业主指定模板；其他项目保持原有通用格式。
    if (isShenyuanProject) {
      try {
        const pages = Array.from({ length: totalPages }, (_, index) => {
          const pdfPage = index + 1;
          const cachedData = pageCache.getPageData(pdfPage);
          const stateData = pageRecognitionData[pdfPage]?.data || pageRecognitionData[pdfPage];
          const pageData = cachedData || stateData || {};
          const pipelineNumber = pageData.pipelineNumber ||
            pageData.pipeline?.text ||
            pageData.pipeline ||
            pageData.materials?.find(item => item?.pipelineNumber)?.pipelineNumber ||
            '';
          const pageNumber = pageData.pageNumber?.text ||
            pageData.pageNumber ||
            pageData.pageInfo?.pageNumber ||
            '';
          const pipeClass = pageData.pipeClass || pageData.pipelineClass || '';
          return { pdfPage, pipelineNumber, pageNumber, pipeClass, pipelineClass: pipeClass };
        });
        const result = await exportWeldTableFromTemplate({
          annotations: processedAnnotations,
          pages,
          fileName,
          projectName: projectContext.projectName
        });
        message.success(`已按申远模板导出 ${result.weldCount} 个焊口、${result.importRowCount} 行数据`);
      } catch (error) {
        console.error('按申远模板导出焊口表失败:', error);
        message.error(`焊口表导出失败：${error.message}`);
      }
      return;
    }

    const excelData = processedAnnotations.map((annotation, index) => {
      const materials = Array.isArray(annotation.materialBindings) && annotation.materialBindings.length > 0
        ? annotation.materialBindings
        : (annotation.materialBinding ? [annotation.materialBinding] : []);
      const material = materials[0] || {};
      const material1 = materials[0] || {};
      const material2 = materials[1] || {};
      const pipelineNumber = annotation.pipelineNumber ||
        annotation.weldData?.pipelineNumber ||
        material1.pipelineNumber ||
        material2.pipelineNumber ||
        annotation.materialBinding?.pipelineNumber ||
        '';
      const getMaterialField = (item, keys, fallback = '') => {
        for (const key of keys) {
          if (item && item[key] !== undefined && item[key] !== null && item[key] !== '') {
            return item[key];
          }
        }
        return fallback;
      };
      const normalizeDiameter = () => {
        const values = materials
          .map(item => String(getMaterialField(item, ['diameter', '管径', 'ND', 'specification'], '') || '').trim())
          .filter(Boolean);
        const direct = values.find(value => !/[xX×*]/.test(value));
        if (direct) return direct;
        const first = values[0] || material.diameter || material.specification || '';
        return String(first).split(/[xX×*]/)[0].trim();
      };
      return {
        '序号': index + 1,
        '管线号': pipelineNumber,
        '焊口': annotation.text || '',
        '章': getBorderShapeName(annotation.borderShape),
        '备注': annotation.remark || '',
        '材料编号1': getMaterialField(material1, ['materialId', '序号', 'ID', 'id'], ''),
        '材料描述1': getMaterialField(material1, ['description', '材料描述', 'DESCRIPTION', 'text'], ''),
        '材料代码1': getMaterialField(material1, ['materialCode', '材料代码', '材料编码', 'ITEM_CODE', 'itemCode'], ''),
        '数量1': getMaterialField(material1, ['quantity', '数量', 'QTY'], ''),
        '材料编号2': getMaterialField(material2, ['materialId', '序号', 'ID', 'id'], ''),
        '材料描述2': getMaterialField(material2, ['description', '材料描述', 'DESCRIPTION', 'text'], ''),
        '材料代码2': getMaterialField(material2, ['materialCode', '材料代码', '材料编码', 'ITEM_CODE', 'itemCode'], ''),
        '数量2': getMaterialField(material2, ['quantity', '数量', 'QTY'], ''),
        '管径': normalizeDiameter(),
        '接头形式': getMaterialField(material, ['jointType', '接头形式', 'type', '类型'], ''),
        '单位': getMaterialField(material, ['unit', '单位'], '')
      };
    });
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(excelData);
    worksheet['!cols'] = [
      { wch: 6 }, { wch: 24 }, { wch: 15 }, { wch: 12 },
      { wch: 20 }, { wch: 12 }, { wch: 40 }, { wch: 22 },
      { wch: 10 }, { wch: 12 }, { wch: 40 }, { wch: 22 },
      { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 10 }
    ];
    XLSX.utils.book_append_sheet(workbook, worksheet, '标注数据');
    XLSX.writeFile(workbook, fileName);
    message.success(`已按通用格式导出 ${processedAnnotations.length} 条标注数据到 ${fileName}`);
  };

  // 打开上传Modal

  return {
    processAllMaterialNumbers,
    handleExportExcel,
  };
}
