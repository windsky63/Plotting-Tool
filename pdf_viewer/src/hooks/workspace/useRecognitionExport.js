import { useCallback } from 'react';
import { message } from 'antd';
// Export recognition results across document pages.
export default function useRecognitionExport({
  pageCache,
  XLSX,
}) {
  const handleExportAllRecognition = useCallback(() => {
    // 🚀 优先从pageCache获取已识别的页面列表（支持1000+页批量识别导出）
    const recognizedPages = pageCache.getRecognizedPages();

    if (recognizedPages.length === 0) {
      message.warning('没有已识别的页面数据可导出');
      return;
    }

    console.log(`📊 准备导出 ${recognizedPages.length} 页识别数据`);

    try {
      const materialData = [];
      const scaffoldData = [];
      let hasMaterials = false;
      let hasScaffolds = false;

      // 🔢 第一遍：收集所有页面数据，提取页码
      const allPagesData = [];
      
      recognizedPages.forEach(pageNum => {
        const pageData = pageCache.getPageData(pageNum);
        if (!pageData) return;
        
        const pageNumber = pageData.pageNumber || '';
        
        // 提取页码数字（可能是 "1"、"2" 或 "1/2" 格式）
        let currentPageNum = 0;
        if (pageNumber) {
          const match = pageNumber.toString().match(/(\d+)/);
          if (match) {
            currentPageNum = parseInt(match[1], 10);
          }
        }
        
        allPagesData.push({
          pageNum,
          pageData,
          currentPageNum
        });
      });
      
      // 🔢 第二遍：根据页码变化划分组，当页码=1时开始新组
      // 通过回溯，找出每个组的总页数
      const groups = []; // [{startIdx, endIdx, totalPages}]
      let groupStartIdx = 0;
      
      for (let i = 0; i < allPagesData.length; i++) {
        const currentPageNum = allPagesData[i].currentPageNum;
        
        // 当页码变回1时（且不是第一条），说明新组开始，前一组结束
        if (currentPageNum === 1 && i > 0) {
          // 前一组结束
          const prevGroupMaxPage = allPagesData[i - 1].currentPageNum || 1;
          groups.push({
            startIdx: groupStartIdx,
            endIdx: i - 1,
            totalPages: prevGroupMaxPage
          });
          groupStartIdx = i;
        }
      }
      
      // 最后一组
      if (allPagesData.length > 0) {
        const lastPageNum = allPagesData[allPagesData.length - 1].currentPageNum || 1;
        groups.push({
          startIdx: groupStartIdx,
          endIdx: allPagesData.length - 1,
          totalPages: lastPageNum
        });
      }
      
      console.log('📊 页码分组:', groups.map(g => `[${g.startIdx}-${g.endIdx}] 共${g.totalPages}页`));
      
      // 创建索引到总页数的映射
      const indexToTotalPages = {};
      groups.forEach(group => {
        for (let i = group.startIdx; i <= group.endIdx; i++) {
          indexToTotalPages[i] = group.totalPages;
        }
      });
      
      // 🔢 第三遍：格式化输出
      allPagesData.forEach(({ pageNum, pageData, currentPageNum }, index) => {
        // 计算"第X页，共N页"格式
        const totalPages = indexToTotalPages[index] || 1;
        const formattedPageNumber = currentPageNum > 0 
          ? `第${currentPageNum}页，共${totalPages}页` 
          : (pageData.pageNumber || '');
        
        // 处理材料数据
        const materials = pageData.materials || [];
        if (materials.length > 0) {
          hasMaterials = true;
          materials.forEach((material, index) => {
            const row = [
              material.column1 || '', // 材料编号
              material.column2 || '', // 材料描述
              material.column3 || '', // 规格
              material.column4 || '', // 材料代码
              material.column5 || '', // 数量
              pageData.pipelineNumber || '', // 管线号
              pageData.drawingNumber || '', // 图号
              formattedPageNumber, // 🔢 格式化后的页码（第X页，共N页）
              pageNum  // PDF页码
            ];
            materialData.push(row);
          });
        }

        // 处理支架数据
        const scaffolds = pageData.scaffolds || [];
        if (scaffolds.length > 0) {
          hasScaffolds = true;
          scaffolds.forEach((scaffold, index) => {
            const row = [
              scaffold.scaffoldInfo || scaffold.text || '', // 支架原编号
              pageData.pipelineNumber || '', // 管线号
              scaffold.groupNumber || '', // 支架序号
              pageNum  // PDF页码
            ];
            scaffoldData.push(row);
          });
        }
      });

      // 如果两种数据都没有，提示用户
      if (!hasMaterials && !hasScaffolds) {
        message.warning('没有识别数据可导出');
        return;
      }

      const wb = XLSX.utils.book_new();

      // 导出材料数据（如果有）
      if (hasMaterials && materialData.length > 0) {
        const materialHeaders = ['材料编号', '材料描述', '规格', '材料代码', '数量', '管线号', '图号', 'OCR页码', 'PDF页码'];
        const materialWsData = [materialHeaders, ...materialData];
        const materialWs = XLSX.utils.aoa_to_sheet(materialWsData);
        
        materialWs['!cols'] = [
          { wch: 10 }, // 材料编号
          { wch: 25 }, // 材料描述
          { wch: 15 }, // 规格
          { wch: 12 }, // 材料代码
          { wch: 8 },  // 数量
          { wch: 15 }, // 管线号
          { wch: 15 }, // 图号
          { wch: 12 }, // OCR页码
          { wch: 12 }  // PDF页码
        ];
        
        XLSX.utils.book_append_sheet(wb, materialWs, '材料表');
      }

      // 导出支架数据（如果有）
      if (hasScaffolds && scaffoldData.length > 0) {
        // 添加序号列
        const scaffoldDataWithIndex = scaffoldData.map((row, index) => [index + 1, ...row]);
        
        const scaffoldHeaders = ['序号', '支架原编号', '管线号', '支架序号', 'PDF页码'];
        const scaffoldWsData = [scaffoldHeaders, ...scaffoldDataWithIndex];
        const scaffoldWs = XLSX.utils.aoa_to_sheet(scaffoldWsData);
        
        scaffoldWs['!cols'] = [
          { wch: 8 },  // 序号
          { wch: 20 }, // 支架原编号
          { wch: 15 }, // 管线号
          { wch: 12 }, // 支架序号
          { wch: 12 }  // PDF页码
        ];
        
        XLSX.utils.book_append_sheet(wb, scaffoldWs, '支架信息');
      }

      const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
      // 根据数据类型决定文件名
      let fileName;
      if (hasScaffolds && !hasMaterials) {
        fileName = `支架信息库_${timestamp}.xlsx`;
      } else if (hasMaterials && !hasScaffolds) {
        fileName = `OCR识别结果_${timestamp}.xlsx`;
      } else {
        fileName = `OCR识别结果_${timestamp}.xlsx`;
      }

      XLSX.writeFile(wb, fileName);
      
      // 显示导出成功消息
      let successMsg = '导出成功：';
      if (hasMaterials) successMsg += ` 材料${materialData.length}条`;
      if (hasMaterials && hasScaffolds) successMsg += '，';
      if (hasScaffolds) successMsg += ` 支架${scaffoldData.length}条`;
      message.success(successMsg);
    } catch (error) {
      console.error('导出失败:', error);
      message.error(`导出失败: ${error.message}`);
    }
  }, [pageCache]);

  // OCR相关状态现在由OCRProvider管理

  return {
    handleExportAllRecognition,
  };
}
