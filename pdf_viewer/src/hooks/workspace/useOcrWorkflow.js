import { useCallback, useEffect } from 'react';
import { message } from 'antd';
import { ocrService } from '../../services/ocrService';
import { ocrDataUtils } from '../../utils/ocrUtils';
// Coordinate templates, OCR requests and service status monitoring.
export default function useOcrWorkflow({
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
}) {
  const validateScaffoldTemplate = useCallback((template) => {
    const errors = [];
    
    // 只进行基本的存在性检查，与单页识别保持一致
    if (!template) {
      errors.push('模板数据为空');
      return { isValid: false, errors };
    }
    
    // 检查模板是否是有效的对象
    if (typeof template !== 'object') {
      errors.push('模板格式不正确');
      return { isValid: false, errors };
    }
    
    // 检查模板大小（只防止明显异常的情况）
    const templateStr = JSON.stringify(template);
    if (templateStr.length < 10) {
      errors.push('模板数据过小');
    } else if (templateStr.length > 5000000) {
      errors.push('模板数据过大');
    }
    
    // 记录模板结构用于调试（但不作为验证失败的原因）
    console.log('🔍 [模板验证] 支架模板结构:', {
      keys: Object.keys(template),
      hasType: !!template.type,
      hasScaffoldFields: !!template.scaffoldFields,
      hasRegions: !!template.regions,
      hasFields: !!template.fields,
      templateSize: templateStr.length
    });
    
    return {
      isValid: errors.length === 0,
      errors: errors
    };
  }, []);

  // 可视化识别处理函数（使用新的OCR服务）
  const handleRecognizeSinglePage = useCallback(async (templateData = null) => {
    if (!pdfFile) {
      message.warning('请先选择PDF文件');
      return;
    }

    // 优先使用传入的模板数据，否则使用状态中的模板
    const templateToUse = templateData || currentTemplate;

    if (!templateToUse) {
      message.error('请先导入模板配置后再进行识别');
      return;
    }

    if (!templateToUse.materialArea) {
      message.warning('识别模板缺少材料表区域，请先绘制材料表区域');
      return;
    }

    // 验证模板是否有有效的区域定义
    // 检测模板类型
    const isMixed = isMixedTemplate(templateToUse);
    const isScaffold = !isMixed && isScaffoldTemplate(templateToUse);
    
    if (isMixed) {
      // 混合模板：同时验证 materialArea 和 scaffoldArea
      console.log('🔀 检测到混合模板（材料+支架），进行阀门识别验证');
      
      if (!templateToUse.materialArea || 
          typeof templateToUse.materialArea.x !== 'number' || 
          typeof templateToUse.materialArea.y !== 'number' ||
          typeof templateToUse.materialArea.width !== 'number' ||
          typeof templateToUse.materialArea.height !== 'number') {
        message.error('混合模板配置无效：材料区域坐标不完整');
        console.error('❌ 混合模板materialArea验证失败:', templateToUse.materialArea);
        return;
      }
      
      if (!templateToUse.scaffoldArea || 
          typeof templateToUse.scaffoldArea.x !== 'number' || 
          typeof templateToUse.scaffoldArea.y !== 'number' ||
          typeof templateToUse.scaffoldArea.width !== 'number' ||
          typeof templateToUse.scaffoldArea.height !== 'number') {
        message.error('混合模板配置无效：支架区域坐标不完整');
        console.error('❌ 混合模板scaffoldArea验证失败:', templateToUse.scaffoldArea);
        return;
      }
    } else if (isScaffold) {
      // 支架模板：验证scaffoldArea
      if (!templateToUse.scaffoldArea || 
          typeof templateToUse.scaffoldArea.x !== 'number' || 
          typeof templateToUse.scaffoldArea.y !== 'number' ||
          typeof templateToUse.scaffoldArea.width !== 'number' ||
          typeof templateToUse.scaffoldArea.height !== 'number') {
        message.error('支架模板配置无效：请先在PDF上绘制支架识别区域');
        console.error('❌ 支架模板验证失败:', templateToUse);
        return;
      }
    } else {
      // 普通模板：验证materialArea
      if (!templateToUse.materialArea || 
          typeof templateToUse.materialArea.x !== 'number' || 
          typeof templateToUse.materialArea.y !== 'number' ||
          typeof templateToUse.materialArea.width !== 'number' ||
          typeof templateToUse.materialArea.height !== 'number') {
        message.error('模板配置无效：请先在PDF上绘制识别区域后再进行OCR识别');
        console.error('❌ 模板验证失败:', templateToUse);
        return;
      }
    }

    try {
      // 设置识别中状态
      updatePageRecognitionStatus(currentPage, 'recognizing');
      updatePageRecognitionData(currentPage, null);
      setVisualizationPanelVisible(true);

      // 🌐 支持Web端：优先使用路径，没有路径时使用文件对象
      let pdfPathOrFile = (typeof pdfFile === 'string' && !pdfFile.startsWith('blob:')) ? pdfFile : window.__lastOpenedPdfPath__;
      if (!pdfPathOrFile && window.__lastOpenedPdfFile__) {
        pdfPathOrFile = window.__lastOpenedPdfFile__;
        console.log('🌐 [Web] 单页识别使用文件对象');
      }
      if (!pdfPathOrFile) {
        updatePageRecognitionStatus(currentPage, 'unrecognized');
        message.error('无法获取PDF文件，请重新打开PDF文件后再试');
        return;
      }

      // 调用单页识别服务
      console.log('🔍 [App.js] 传给识别服务的 templateToUse.columns:', templateToUse?.columns, '数量:', templateToUse?.columns?.length || 0);
      const recognitionData = await ocrContext.handleRecognizeSinglePage(templateToUse, currentPage, pdfPathOrFile);
      
      console.log('📥 App.js 接收到识别数据:', {
        materials: recognitionData.materials?.length || 0,
        scaffolds: recognitionData.scaffolds?.length || 0,
        detections: recognitionData.detections?.length || 0,
        keys: Object.keys(recognitionData)
      });
      
      // 更新识别结果
      updatePageRecognitionData(currentPage, recognitionData);
      updatePageRecognitionStatus(currentPage, 'completed');
      if (templateToUse?.materialArea) {
        const materials = Array.isArray(recognitionData.materials) ? recognitionData.materials : [];
        const rawLogicalRows = materials.map((material, index) => {
          const columnValues = Array.from({ length: 12 }, (_, columnIndex) => {
            const key = `column${columnIndex + 1}`;
            return material?.[key] ?? '';
          });
          const hasRawColumns = columnValues.some(value => value !== undefined && value !== null && String(value).trim());
          if (hasRawColumns) {
            return columnValues;
          }

          return [
            material.序号 || material.ID || material.id || index + 1,
            material.材料描述 || material.DESCRIPTION || material.description || material.text || '',
            material.规格 || material.ND || material.specification || '',
            material.材料代码 || material.材料编码 || material.ITEM_CODE || material.itemCode || '',
            material.数量 || material.QTY || material.quantity || '',
            material.单位 || material.unit || '',
            material.类型 || material.type || ''
          ];
        });
        handleMaterialRowsChange(materials, rawLogicalRows, currentPage);
      } else {
        handleMaterialRowsChange([], [], currentPage);
      }

    } catch (error) {
      console.error('识别失败:', error);
      updatePageRecognitionStatus(currentPage, 'unrecognized');
      message.error(`识别失败: ${error.message}`);
    }
  }, [pdfFile, currentPage, currentTemplate, updatePageRecognitionData, updatePageRecognitionStatus, ocrContext, handleMaterialRowsChange]);

  const handleRecognizeAll = useCallback(async () => {
    if (!pdfFile) {
      message.warning('请先选择PDF文件');
      return;
    }

    try {
      // 设置当前页面识别中状态
      updatePageRecognitionStatus(currentPage, 'recognizing');
      updatePageRecognitionData(currentPage, null);

      // 模拟识别过程
      setTimeout(() => {
        const mockData = {
          drawingNumber: 'DWG-ALL-001',
          pipelineNumber: 'PL-MAIN-001',
          pageNumber: `1-${totalPages}`,
          materials: [
            {
              key: '1',
              index: 1,
              name: '钢管',
              specification: 'Φ108×4',
              quantity: 120,
              unit: 'm',
              remark: '碳钢'
            },
            {
              key: '2',
              index: 2,
              name: '弯头',
              specification: 'Φ108×4-90°',
              quantity: 40,
              unit: '个',
              remark: '无缝'
            },
            {
              key: '3',
              index: 3,
              name: '法兰',
              specification: 'DN100 PN16',
              quantity: 80,
              unit: '个',
              remark: '对焊'
            },
            {
              key: '4',
              index: 4,
              name: '阀门',
              specification: 'DN100 球阀',
              quantity: 12,
              unit: '个',
              remark: '手动'
            },
            {
              key: '5',
              index: 5,
              name: '支架',
              specification: 'L50×5',
              quantity: 24,
              unit: '套',
              remark: '角钢'
            }
          ]
        };

        // 为所有页面设置识别数据
        for (let i = 1; i <= totalPages; i++) {
          const pageData = {
            ...mockData,
            drawingNumber: `DWG-${i.toString().padStart(3, '0')}`,
            pageNumber: i
          };
          updatePageRecognitionData(i, pageData);
          updatePageRecognitionStatus(i, 'completed');
        }
        setVisualizationPanelVisible(true);
        // 只有识别完成才显示成功提示
      }, 5000);

    } catch (error) {
      console.error('识别失败:', error);
      updatePageRecognitionStatus(currentPage, 'unrecognized');
      message.error('识别失败，请重试');
    }
  }, [pdfFile, totalPages, currentPage, currentTemplate, updatePageRecognitionData, updatePageRecognitionStatus]);
  
  // 使用useCallback确保事件处理函数能访问最新状态
  const handleTemplateImport = useCallback((event) => {
    const template = event.detail;
    setCurrentTemplate(template);
    setTemplateUploaded(true);
    
    // 检测模板类型（优先级：混合 > 支架 > 普通）
    const isMixed = isMixedTemplate(template);
    const isScaffold = !isMixed && isScaffoldTemplate(template);
    
    setMixedTemplateUploaded(isMixed);
    setScaffoldTemplateUploaded(isScaffold);
    
    if (isMixed) {
      message.success('混合模板导入成功！可以使用阀门识别功能（包含材料表和支架区域）。');
      console.log('✅ 检测到混合模板:', {
        hasMaterialArea: !!template.materialArea,
        hasScaffoldArea: !!template.scaffoldArea,
        hasPageNumberArea: !!template.pageNumberArea
      });
    } else if (isScaffold) {
      message.success('支架模板导入成功！可以使用支架识别功能了。');
    } else {
      message.success('模板导入成功！');
    }

    // 如果有PDF文件，可以直接使用新导入的模板进行识别
    if (pdfFile && event.detail.autoRecognize) {
      handleRecognizeSinglePage(template);
    }
  }, [pdfFile, handleRecognizeSinglePage, isScaffoldTemplate, isMixedTemplate]);

  const handleTemplateClear = useCallback((event) => {
    setCurrentTemplate(null);
    setTemplateUploaded(false);
    setScaffoldTemplateUploaded(false);
    setMixedTemplateUploaded(false);
  }, []);

  const handleTemplateUpdate = useCallback((event) => {
    const template = event.detail;
    setCurrentTemplate(template);
    setTemplateUploaded(true);

    const isMixed = isMixedTemplate(template);
    const isScaffold = !isMixed && isScaffoldTemplate(template);
    setMixedTemplateUploaded(isMixed);
    setScaffoldTemplateUploaded(isScaffold);
  }, [isScaffoldTemplate, isMixedTemplate]);

  // 监听模板导入事件
  useEffect(() => {
    window.addEventListener('template-imported', handleTemplateImport);
    window.addEventListener('template-updated', handleTemplateUpdate);
    window.addEventListener('template-cleared', handleTemplateClear);

    return () => {
      window.removeEventListener('template-imported', handleTemplateImport);
      window.removeEventListener('template-updated', handleTemplateUpdate);
      window.removeEventListener('template-cleared', handleTemplateClear);
    };
  }, [handleTemplateImport, handleTemplateUpdate, handleTemplateClear]);

  // 监听OCR服务状态变化
  useEffect(() => {
    console.log('🚀 [前端] 初始化OCR服务状态监听...');
    if (window.electronAPI && window.electronAPI.onOCRServerStatus) {
      console.log('✅ [前端] electronAPI 和 onOCRServerStatus 都可用');
      let lastStatusMessage = ''; // 记录上次状态消息，避免重复显示
      
      const handleOCRServerStatus = (statusData) => {
        console.log('🔔 [前端] 收到OCR服务状态更新:', statusData);
        
        setOcrServerStatus(prev => {
          console.log('🔄 [前端] 当前状态:', prev, '→ 新状态:', statusData);
          
          // 如果状态没有变化，不更新
          if (prev.status === statusData.status && prev.message === statusData.message) {
            console.log('⏭️ [前端] 状态未变化，跳过更新');
            return prev;
          }
          
          const newStatus = {
            status: statusData.status,
            message: statusData.message,
            isReady: statusData.status === 'ready'
          };
          
          console.log('✅ [前端] 状态已更新:', newStatus);
          return newStatus;
        });

        // 显示状态消息（避免重复消息）- 已取消弹出提示，仅保留控制台输出
        if (statusData.message !== lastStatusMessage) {
          lastStatusMessage = statusData.message;
          
          console.log('💬 [前端] 显示状态消息:', statusData.message);
          
          // 已取消所有弹出提示，仅保留控制台日志
          // if (statusData.status === 'ready') {
          //   message.success(statusData.message, 2);
          // } else if (statusData.status === 'error') {
          //   message.error(statusData.message, 5);
          // } else if (statusData.status === 'starting') {
          //   message.info(statusData.message, 2);
          // }
        } else {
          console.log('🔇 [前端] 跳过重复消息:', statusData.message);
        }
      };

      console.log('🎧 [前端] 设置OCR服务状态监听器');
      window.electronAPI.onOCRServerStatus(handleOCRServerStatus);

      // 页面加载完成后主动查询一次OCR服务状态
      const checkInitialStatus = async () => {
        try {
          console.log('🔍 [前端] 开始主动查询OCR状态...');
          const status = await window.electronAPI.getOCRServerStatus();
          console.log('📊 [前端] 主动查询结果:', status);
          
          const statusData = {
            status: status.isHealthy ? 'ready' : 
                   (status.isStarting || (status.isRunning && !status.isHealthy)) ? 'starting' : 
                   'error',
            message: status.isHealthy ? 'OCR服务已就绪' : 
                    (status.isStarting || (status.isRunning && !status.isHealthy)) ? '正在启动OCR服务...' : 
                    'OCR服务未运行'
          };
          
          console.log('🎯 [前端] 计算出的状态:', statusData);
          handleOCRServerStatus(statusData);
        } catch (error) {
          console.error('❌ [前端] 查询状态失败:', error);
          // 查询失败时设置为启动中状态
          handleOCRServerStatus({
            status: 'starting',
            message: '正在检查OCR服务状态...'
          });
        }
      };

      // 同步状态的额外方法
      const syncStatus = async () => {
        try {
          if (window.electronAPI.syncOCRServerStatus) {
            console.log('🔄 [前端] 尝试同步OCR状态...');
            await window.electronAPI.syncOCRServerStatus();
          } else {
            console.log('⚠️ [前端] syncOCRServerStatus API 不可用');
          }
        } catch (error) {
          console.error('❌ [前端] 同步状态失败:', error);
        }
      };

      // 多次检查确保状态同步
      const timer1 = setTimeout(checkInitialStatus, 500);
      const timer2 = setTimeout(checkInitialStatus, 2000);
      const timer3 = setTimeout(syncStatus, 1000);
      const timer4 = setTimeout(syncStatus, 3000);

      return () => {
        clearTimeout(timer1);
        clearTimeout(timer2);
        clearTimeout(timer3);
        clearTimeout(timer4);
        if (window.electronAPI.removeOCRServerStatusListener) {
          window.electronAPI.removeOCRServerStatusListener();
        }
      };
    } else {
      // Web端：使用HTTP轮询检查OCR服务状态
      console.log('🌐 [前端] Web模式：使用HTTP轮询检查OCR服务状态');
      
      let isMounted = true;
      
      const checkOCRServiceHealth = async () => {
        try {
          const healthData = await ocrService.healthCheck();

          if (!healthData.available) {
            throw new Error(healthData.error || `OCR service unavailable: ${healthData.url}`);
          }

          if (isMounted) {
            setServiceStatusIfChanged(setOcrServerStatus, {
              status: healthData.ready ? 'ready' : 'starting',
              message: healthData.ready
                ? (healthData.stale ? 'OCR服务已就绪（状态检查延迟）' : 'OCR服务已就绪')
                : (healthData.transient ? 'OCR服务状态检查中...' : (healthData.error || 'OCR服务正在初始化...')),
              isReady: healthData.ready
            });
          }
        } catch (error) {
          if (isMounted) {
            if (error.name === 'AbortError') {
              setServiceStatusIfChanged(setOcrServerStatus, {
                status: 'error',
                message: 'OCR服务连接超时',
                isReady: false
              });
            } else {
              setServiceStatusIfChanged(setOcrServerStatus, {
                status: 'error',
                message: 'OCR服务未运行',
                isReady: false
              });
            }
          }
          console.log('⚠️ [Web] OCR服务不可用:', error.message);
        }
      };
      
      // 初始检查
      checkOCRServiceHealth();
      
      // Initial health is checked immediately; a slower heartbeat avoids
      // reconciling the full annotation workspace every five seconds.
      const intervalId = setInterval(checkOCRServiceHealth, 30000);
      
      return () => {
        isMounted = false;
        clearInterval(intervalId);
      };
    }
  }, []);

  // 重启OCR服务
  const handleRestartOCRServer = useCallback(async () => {
    try {
      setOcrServerStatus(prev => ({
        ...prev,
        status: 'starting',
        message: '正在重启OCR服务...',
        isReady: false
      }));

      if (window.electronAPI && window.electronAPI.restartOCRServer) {
        const result = await window.electronAPI.restartOCRServer();
        if (result.success) {
          message.success(result.message, 3);
        } else {
          message.error(result.message, 5);
          setOcrServerStatus(prev => ({
            ...prev,
            status: 'error',
            message: result.message,
            isReady: false
          }));
        }
      } else {
        // Web端：尝试检查OCR服务状态
        message.info('正在检查OCR服务状态...', 2);
        
        try {
          const healthResult = await ocrService.healthCheck({ force: true });
          
          if (healthResult.available && healthResult.ready) {
            message.success('OCR服务运行正常', 3);
            setOcrServerStatus({
              status: 'ready',
              message: 'OCR服务已就绪',
              isReady: true
            });
          } else {
            message.warning('OCR服务未运行，请检查 MinerU 或 OCR.exe', 8);
            setOcrServerStatus({
              status: 'error',
              message: 'OCR服务未运行',
              isReady: false
            });
          }
        } catch (error) {
          // 连接失败
          message.warning(
            <span>
              无法连接OCR服务。请手动启动：<br/>
              1. 运行 <code>ocr_server/ocr_server.exe</code><br/>
              2. 或使用 <code>start-web-mode.bat</code> 一键启动
            </span>,
            8
          );
          setOcrServerStatus({
            status: 'error',
            message: '请手动启动OCR服务',
            isReady: false
          });
        }
      }
    } catch (error) {
      console.error('重启OCR服务失败:', error);
      message.error(`重启OCR服务失败: ${error.message}`, 5);
      setOcrServerStatus(prev => ({
        ...prev,
        status: 'error',
        message: `重启失败: ${error.message}`,
        isReady: false
      }));
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    const checkMineruHealth = async () => {
      try {
        const healthData = await checkWebOcrReady();
        if (!isMounted) return;

        setServiceStatusIfChanged(setMineruServerStatus, {
          status: healthData.ready ? 'ready' : 'starting',
          message: healthData.ready ? 'MinerU服务已就绪' : (healthData.error || 'MinerU服务正在初始化...'),
          isReady: healthData.ready
        });
      } catch (error) {
        if (!isMounted) return;
        setServiceStatusIfChanged(setMineruServerStatus, {
          status: 'error',
          message: error.name === 'AbortError' ? 'MinerU服务连接超时' : 'MinerU服务未运行',
          isReady: false
        });
      }
    };

    checkMineruHealth();
    const intervalId = setInterval(checkMineruHealth, 30000);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
    };
  }, [checkWebOcrReady]);

  // 支架识别事件处理函数
  const handleScaffoldOCRAction = useCallback(async (event) => {
    const { action, pageRange } = event.detail;
    
    if (!pdfFile) {
      message.error('请先选择PDF文件');
      return;
    }
    
    if (!scaffoldTemplateUploaded || !currentTemplate || !isScaffoldTemplate(currentTemplate)) {
      message.error('请先导入支架模板');
      return;
    }
    
    console.log('🏗️ 支架识别事件:', action);
    
    if (action === 'recognizeScaffoldSinglePage') {
      setTimeout(async () => {
        if (!pdfFile) {
          message.error('请先选择PDF文件');
          return;
        }
        
        try {
          console.log('🏗️ 开始支架单页识别...');
          await handleRecognizeSinglePage(currentTemplate);
          console.log('🏗️ 支架单页识别完成，可视化面板应该已显示');
        } catch (error) {
          console.error('🏗️ 支架识别失败:', error);
          
          // 检查是否为支架模板相关错误
          if (error.message.includes('NoneType') || error.message.includes('500')) {
            message.error({
              content: (
                <div>
                  <div>支架识别失败</div>
                  <div style={{ fontSize: '12px', color: '#666', marginTop: '4px' }}>
                    OCR服务器可能不支持当前的支架模板格式，请检查服务器端配置
                  </div>
                </div>
              ),
              duration: 6
            });
          } else {
            message.error('支架识别失败: ' + error.message);
          }
        }
      }, 0);
    } else if (action === 'recognizeScaffoldAll' || action === 'recognizeScaffoldSelectedPages') {
      setTimeout(async () => {
        try {
          // 🌐 支持Web端：优先使用路径，没有路径时使用文件对象
          let pdfPathOrFile = (typeof pdfFile === 'string' && !pdfFile.startsWith('blob:')) ? pdfFile : window.__lastOpenedPdfPath__;
          if (!pdfPathOrFile && window.__lastOpenedPdfFile__) {
            pdfPathOrFile = window.__lastOpenedPdfFile__;
            console.log('🌐 [Web] 支架识别使用文件对象');
          }
          if (!pdfPathOrFile) {
            message.error('无法获取PDF文件，请重新打开PDF文件后再试');
            return;
          }
          
          // 验证支架模板格式（仅记录，不阻止执行）
          console.log('🔍 验证支架模板格式...');
          const templateValidation = validateScaffoldTemplate(currentTemplate);
          if (!templateValidation.isValid) {
            console.warn('⚠️ 模板验证警告:', templateValidation.errors);
            message.warning({
              content: (
                <div>
                  <div>模板格式警告</div>
                  <div style={{ fontSize: '12px', color: '#666', marginTop: '4px' }}>
                    {templateValidation.errors.join('；')} - 继续执行识别
                  </div>
                </div>
              ),
              duration: 4
            });
            // 不返回，继续执行识别
          }
          
          let successCount = 0;
          let errorCount = 0;
          let hasNoneTypeError = false;
          
          await ocrContext.startRecognizeAll({
            pdfPath: pdfPathOrFile,
            template: currentTemplate,
            totalPages: totalPages, // 🌐 Web端需要总页数
            pageRange: action === 'recognizeScaffoldSelectedPages' ? pageRange : null,
            onPageStart: (page) => {
              updatePageRecognitionStatus(page, 'recognizing');
            },
            onPageComplete: (page, data) => {
              updatePageRecognitionData(page, data);
              updatePageRecognitionStatus(page, 'recognized');
              successCount++;
            },
            onError: (page, error) => {
              console.error(`支架识别页面 ${page} 失败:`, error);
              updatePageRecognitionStatus(page, 'unrecognized');
              errorCount++;
              
              // 检查是否为支架模板相关错误
              if (error.includes('NoneType') || error.includes('500')) {
                hasNoneTypeError = true;
                console.warn(`📋 页面 ${page} 支架识别失败，可能是模板格式问题`);
              }
            }
          });
          
          // 根据识别结果显示不同的提示
          if (successCount > 0 && errorCount === 0) {
            message.success(`支架批量识别完成！成功识别 ${successCount} 页`);
          } else if (successCount > 0) {
            message.warning(`支架批量识别完成！成功 ${successCount} 页，失败 ${errorCount} 页`);
          } else {
            // 所有页面都失败
            if (hasNoneTypeError) {
              message.error({
                content: (
                  <div>
                    <div>支架批量识别失败</div>
                    <div style={{ fontSize: '12px', color: '#666', marginTop: '4px' }}>
                      OCR服务器可能不支持当前的支架模板格式，请检查模板配置或联系技术支持
                    </div>
                  </div>
                ),
                duration: 8
              });
            } else {
              message.error(`支架批量识别失败！所有 ${errorCount} 页都识别失败`);
            }
          }
        } catch (error) {
          console.error('支架批量识别失败:', error);
          message.error('支架批量识别失败: ' + error.message);
        }
      }, 0);
    }
  }, [pdfFile, scaffoldTemplateUploaded, currentTemplate, isScaffoldTemplate, handleRecognizeSinglePage, ocrContext, updatePageRecognitionStatus, updatePageRecognitionData]);
  
  // 监听支架识别事件
  useEffect(() => {
    window.addEventListener('scaffold-ocr-action', handleScaffoldOCRAction);
    return () => {
      window.removeEventListener('scaffold-ocr-action', handleScaffoldOCRAction);
    };
  }, [handleScaffoldOCRAction]);

  // OCR结果导出处理函数
  const handleExportOcrResults = useCallback(async (results) => {
    try {
      const { fileName } = await ocrDataUtils.exportLogicalRowsToExcel(results, pdfFileName, enableMaterialEncoding);
    } catch (error) {
      console.error('导出失败:', error);
      message.error('导出失败');
    }
  }, [pdfFileName, enableMaterialEncoding]);

  // OCR关联处理函数
  const handleOcrAssociation = useCallback(async () => {
    try {
      const ocrResults = ocrService.associateWeldSeamWithOCR(weldSeamDataFromAnnotations, window.lastOcrLogicalRows);
      setCurrentOcrResults(ocrResults);
      setOcrResultsVisible(true);
    } catch (error) {
      console.error('关联失败:', error);
      message.error('关联失败');
    }
  }, []);

  return {
    handleRecognizeSinglePage,
    handleRecognizeAll,
    handleRestartOCRServer,
    handleExportOcrResults,
    handleOcrAssociation,
  };
}
