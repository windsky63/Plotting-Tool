import { useCallback, useRef, useEffect } from "react";
import { scaleAnnotationValue } from "../../utils/pageAnnotationScale";
import { message } from "antd";
import { buildScaffoldMaterialLibrary, isScaffoldDetection, cleanScaffoldText } from "../../utils/scaffoldRecognitionUtils";

// Create single-page and cross-page scaffold annotation commands.
export default function useScaffoldAnnotations({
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
}) {
  const {
    markAnnotationDraftDirty,
  } = draftPersistence;
  const {
    pageSize,
    scale,
  } = documentState;
  const handleAddScaffoldAnnotation = useCallback((scaffoldInfo, pageNumber) => {
    markAnnotationDraftDirty();
    console.log('🏗️ 添加支架标注:', scaffoldInfo, '页码:', pageNumber);
    
    // 🚀 从pageCache获取页面尺寸信息
    const pageData = pageCache.getPageData(pageNumber);
    
    console.log('🔍 调试页面数据结构:', {
      pageNumber,
      pageData: pageData,
      hasPageInfo: !!pageData?.pageInfo,
      dataKeys: pageData ? Object.keys(pageData) : 'null',
      currentPageSize: pageSize
    });
    
    // 优先使用当前页面尺寸，如果没有则使用OCR数据中的页面信息，最后使用默认值
    const pageWidth = pageSize?.width || pageData?.pageInfo?.page_width || 1190;
    const pageHeight = pageSize?.height || pageData?.pageInfo?.page_height || 841;
    
    console.log('📏 使用的页面尺寸:', { width: pageWidth, height: pageHeight });
    
    // 坐标转换分析：
    // 1. OCR相对坐标(0-1)是基于 scale * 2.0 渲染的PDF页面
    // 2. pageWidth/pageHeight 已经是 scale * 2.0 渲染后的尺寸
    // 3. 标注坐标需要是未缩放的PDF页面坐标（渲染时会乘以scale）
    // 4. 转换公式：相对坐标 * 渲染后尺寸 / scale = 未缩放页面坐标
    const annotationX = (scaffoldInfo.x * pageWidth) / scale;
    const annotationY = (scaffoldInfo.y * pageHeight) / scale;
    
    console.log('🔄 详细坐标转换分析:', {
      '1_OCR原始相对坐标': { x: scaffoldInfo.x, y: scaffoldInfo.y },
      '2_页面尺寸来源': pageSize?.width ? 'PDF实时尺寸' : (pageData?.pageInfo ? 'OCR数据' : '默认值'),
      '3_页面尺寸': { width: pageWidth, height: pageHeight },
      '4_当前缩放比例': scale,
      '5_PDF渲染比例': scale * 2.0,
      '6_计算过程': {
        步骤1_相对坐标转渲染后绝对坐标: `${scaffoldInfo.x} * ${pageWidth} = ${scaffoldInfo.x * pageWidth}`,
        步骤2_转换为未缩放页面坐标: `${scaffoldInfo.x * pageWidth} / ${scale} = ${annotationX}`
      },
      '7_最终标注坐标': { x: annotationX, y: annotationY },
      '8_标注渲染时会乘以': scale,
      '9_最终屏幕坐标': { x: annotationX * scale, y: annotationY * scale }
    });
    
    // 计算当前页面已有的支架标注数量
    const existingScaffoldCount = annotations.filter(ann => 
      ann.page === pageNumber && ann.isScaffoldAnnotation
    ).length;
    
    // 生成简化编号
    const simplifiedNumber = `S${existingScaffoldCount + 1}`;
    const annotationPageSize = { width: pageWidth, height: pageHeight };
    const scaledFontSize = scaleAnnotationValue(annotationFontSize, annotationPageSize, 34);
    const scaledFrameSize = scaleAnnotationValue(annotationFrameSize || 56.7, annotationPageSize, 56.7);
    
    const newAnnotation = {
      id: Date.now().toString(),
      type: 'text', // 添加类型标识，确保在标注信息栏显示
      startX: annotationX,
      startY: annotationY,
      endX: annotationX,
      endY: annotationY,
      text: simplifiedNumber, // 使用简化编号
      page: pageNumber,
      color: '#FF0000', // 支架标注使用红色
      borderShape: 'diamond', // 使用菱形
      fontSize: scaledFontSize,
      frameSize: scaledFrameSize,
      ruleId: null, // 支架标注不使用规则
      materialNumber: '', // 初始为空
      scaffoldNumber: scaffoldInfo.text, // 保存原始支架编号
      simplifiedNumber: simplifiedNumber, // 保存简化编号
      isScaffoldAnnotation: true, // 标记为支架标注
      isUploaded: false // 新添加的标注默认未上传
    };
    
    // 创建撤销命令
    const command = createAnnotationCommand(
      `添加支架标注: ${simplifiedNumber} (${scaffoldInfo.text})`,
      () => {
        setAnnotations(prev => [...prev, newAnnotation]);
      },
      () => {
        setAnnotations(prev => prev.filter(ann => ann.id !== newAnnotation.id));
      }
    );
    
    // 执行命令并添加到撤销系统
    undoRedoSystem.executeCommand(command);
    
    console.log(`✅ 已添加支架标注: ${simplifiedNumber} (${scaffoldInfo.text}) 在页面 ${pageNumber}`);
  }, [annotationFontSize, annotationFrameSize, createAnnotationCommand, undoRedoSystem, scale, pageCache, pageSize, annotations]);

  // 处理全局批量添加支架标注（所有页面）
  const globalScaffoldTaskRef = useRef(null);
  const handleBatchAddAllScaffoldAnnotations = useCallback(async () => {
    const scope = pageCache.scope;
    if (globalScaffoldTaskRef.current === scope) return;
    globalScaffoldTaskRef.current = scope;
    const revisions = new Map(pageCache.revisions);
    try {
    markAnnotationDraftDirty();
    console.log('🚀 开始全局批量添加支架标注...');
    
    // 🚀 从pageCache获取所有已识别的页面（支持1000+页批量识别）
    const allRecognizedPages = pageCache.getRecognizedPages();
    
    // 调试：打印当前页面识别数据的概要
    const debugInfo = allRecognizedPages.slice(0, 10).map(pageNum => {
      const pageData = pageCache.getPageData(pageNum);
      return {
        page: pageNum,
        hasData: !!pageData,
        isScaffoldMode: pageData?.isScaffoldMode,
        scaffoldDataCount: pageData?.scaffoldData?.length || pageData?.scaffolds?.length || 0,
        detectionsCount: pageData?.detections?.length || 0
      };
    });
    console.log('🔍 全局批量标注 - 调试识别数据概要 (前10页):', debugInfo);
    
    // 获取所有已识别的页面数据
    console.log('🔍 开始过滤已识别的页面...');
    const recognizedPages = allRecognizedPages;

    console.log(`🔍 过滤结果: ${recognizedPages.length} 个有效页面`);

    if (recognizedPages.length === 0) {
      message.warning('没有已识别的支架数据可进行批量标注');
      return;
    }

    const allRecognizedMaterials = pageCache.getRecognizedPages()
      .flatMap(pageNum => pageCache.getPageData(pageNum)?.materials || []);
    const scaffoldMaterialLibrary = buildScaffoldMaterialLibrary([
      ...materialBindingRows,
      ...allRecognizedMaterials
    ]);
    console.log(`📚 支架材料库生成完成，共 ${scaffoldMaterialLibrary.length} 条`, scaffoldMaterialLibrary.map(item => item.description));

    // 收集所有页面的支架数据（按图号分组）
    console.log('🔍 开始收集支架数据...');
    let allScaffoldInfos = [];
    let scaffoldCounter = 1; // 当前组的支架计数器
    let lastDrawingNumber = null; // 上一页的图号
    
    for (const pageNum of recognizedPages) {
      let scaffoldDetections = [];
      let currentPageInfo = ''; // 在外层声明，确保整个迭代中都可访问
      let currentDrawingNumber = ''; // 当前图号
      
      try {
        console.log(`🔍 处理页面 ${pageNum}...`);
        // 🚀 从pageCache获取数据（支持1000+页批量识别）
        const pageData = await pageCache.readFullPage(pageNum, { scope });
        if (!pageData) throw new Error(`第 ${pageNum} 页完整识别结果不可用`);
        
        // 获取当前页的图纸页码和图号
        currentPageInfo = pageData.pageNumber || '';
        currentDrawingNumber = pageData.drawingNumber || '';
        console.log(`🔍 页面 ${pageNum} - 图纸页码: "${currentPageInfo}", 图号: "${currentDrawingNumber}"`);
        
        // 检测图号是否变化（按图号分组，图号变化时重置计数器）
        if (currentDrawingNumber && lastDrawingNumber && currentDrawingNumber !== lastDrawingNumber) {
          console.log(`🔄 检测到图号变化: "${lastDrawingNumber}" → "${currentDrawingNumber}"，支架编号重置`);
          scaffoldCounter = 1; // 重置计数器
        }
        
        // 更新上一个图号
        if (currentDrawingNumber) {
          lastDrawingNumber = currentDrawingNumber;
        }
        
        // 支架模式：从scaffoldData获取支架和阀门信息
        const scaffoldDataList = pageData.scaffoldData || pageData.scaffolds || [];
        if (pageData.isScaffoldMode && scaffoldDataList.length > 0) {
          console.log(`🔍 页面 ${pageNum} 支架模式，原始scaffoldData:`, scaffoldDataList);
          
          scaffoldDetections = scaffoldDataList.map(scaffoldItem => {
            const isValve = scaffoldItem.isValveInfo === true || scaffoldItem.itemType === 'valve';
            
            return {
              text: scaffoldItem.scaffoldInfo || scaffoldItem.text || scaffoldItem.originalText || '',
              box: scaffoldItem.position ? [[scaffoldItem.position.x, scaffoldItem.position.y]] : null,
              area_type: isValve ? 'valve' : 'scaffold',
              score: 1.0,
              isValve: isValve,                    // 标记是否为阀门
              mergedFrom: scaffoldItem.mergedFrom  // 保留合并来源
            };
          }).filter(item => {
            // 阀门信息直接接受
            if (item.isValve) {
              console.log(`🔧 检查阀门信息 "${item.text}": ✅ 有效`);
              return true;
            }
            
            // 支架信息需要验证：编号规则或命中支架材料库
            const matchResult = isScaffoldDetection(item.text, scaffoldMaterialLibrary);
            if (matchResult.matched) {
              item.scaffoldMatchSource = matchResult.source;
              item.supportMaterial = matchResult.libraryMatch?.material || null;
              item.supportMaterialDescription = matchResult.libraryMatch?.description || '';
            }
            console.log(`🔍 检查支架 "${item.text}": ${matchResult.matched ? `✅ 有效(${matchResult.source})` : '❌ 无效'}`);
            return matchResult.matched;
          });
          
          const valveCount = scaffoldDetections.filter(d => d.isValve).length;
          const scaffoldCount = scaffoldDetections.length - valveCount;
          console.log(`🔍 页面 ${pageNum} 过滤结果: 支架${scaffoldCount}个, 阀门${valveCount}个`);
        } else {
          // 普通模式：从detections筛选支架检测结果
          const detections = pageData.detections || [];
          scaffoldDetections = detections.filter(detection => {
            const detectionText = detection.text || detection.scaffoldInfo || detection.originalText || '';
            const matchResult = isScaffoldDetection(detectionText, scaffoldMaterialLibrary);
            if (matchResult.matched) {
              detection.scaffoldMatchSource = matchResult.source;
              detection.supportMaterial = matchResult.libraryMatch?.material || null;
              detection.supportMaterialDescription = matchResult.libraryMatch?.description || '';
            }
            return matchResult.matched;
          });
          console.log(`🔍 页面 ${pageNum} 普通模式，支架检测数量: ${scaffoldDetections.length}`);
        }

        if (scaffoldDetections.length === 0) {
          console.log(`⚠️ 页面 ${pageNum} 没有有效的支架数据，跳过`);
          continue; // 跳过没有支架的页面
        }
      } catch (error) {
        console.error(`❌ 处理页面 ${pageNum} 时出错:`, error);
        throw error;
      }

      // 对当前页面的支架检测结果按编号排序
      const sortedScaffoldDetections = [...scaffoldDetections].sort((a, b) => {
        const getScaffoldNumber = (text) => {
          if (!text) return 0;
          const match = text.match(/S-?(\d+)/i);
          return match ? parseInt(match[1], 10) : 0;
        };
        return getScaffoldNumber(a.text) - getScaffoldNumber(b.text);
      });

      // 为每个支架/阀门分配编号（支架按图纸页码分组编号，阀门保留原始编号）
      sortedScaffoldDetections.forEach(detection => {
        // 计算中心点坐标（相对于PDF页面）
        let centerX, centerY;
        
        if (detection.box && detection.box.length >= 4) {
          // 完整边界框格式：[[x1,y1], [x2,y1], [x2,y2], [x1,y2]]
          centerX = detection.box[0][0] + (detection.box[1][0] - detection.box[0][0]) / 2;
          centerY = detection.box[0][1] + (detection.box[2][1] - detection.box[0][1]) / 2;
        } else if (detection.box && detection.box.length === 1) {
          // 简化格式：[[x, y]] - 支架模式下的格式
          centerX = parseFloat(detection.box[0][0]);
          centerY = parseFloat(detection.box[0][1]);
        } else {
          // 没有位置信息，使用默认值
          const itemType = detection.isValve ? '阀门' : '支架';
          console.warn(`⚠️ ${itemType} "${detection.text}" 缺少位置信息，使用默认坐标`);
          centerX = 0.5;
          centerY = 0.5;
        }
        
        // 对于支架，使用清洗后的文本；对于阀门，使用原始文本
        let displayText = detection.text;
        if (!detection.isValve) {
          // 支架：使用清洗后的文本
          const cleanedText = cleanScaffoldText(detection.text);
          displayText = cleanedText ? cleanedText.replace('/', '') : detection.text.replace('/', '');
        } else {
          // 阀门：使用原始文本
          displayText = detection.text.replace('/', '');
        }
        
        const itemInfo = {
          pageNumber: parseInt(pageNum),
          originalText: displayText, // 支架使用清洗后的文本，阀门使用原始文本
          rawText: detection.text,   // 保留原始OCR文本用于调试
          drawingPageNumber: currentPageInfo, // 图纸页码
          drawingNumber: currentDrawingNumber, // 🆕 图号
          x: centerX,
          y: centerY,
          detection: detection,
          isValve: detection.isValve || false,
          mergedFrom: detection.mergedFrom,
          scaffoldMatchSource: detection.scaffoldMatchSource || '',
          supportMaterial: detection.supportMaterial || null,
          supportMaterialDescription: detection.supportMaterialDescription || ''
        };
        
        // 仅为支架分配组编号，阀门不需要编号
        if (!detection.isValve) {
          itemInfo.groupNumber = scaffoldCounter++; // 支架按图号分组编号
        }
        
        allScaffoldInfos.push(itemInfo);
      });
    };

    const totalValveCount = allScaffoldInfos.filter(info => info.isValve).length;
    const totalScaffoldCount = allScaffoldInfos.length - totalValveCount;
    
    console.log(`📊 收集到 ${allScaffoldInfos.length} 项，分布在 ${recognizedPages.length} 页 (支架:${totalScaffoldCount}, 阀门:${totalValveCount})`);
    console.log('🔍 详细信息:', allScaffoldInfos.map(info => ({
      类型: info.isValve ? '🔧 阀门' : '🏗️ 支架',
      PDF页码: info.pageNumber,
      图号: info.drawingNumber || '-',
      图纸页码: info.drawingPageNumber,
      原始文本: info.originalText,
      分组编号: info.groupNumber || '-',
      坐标: `(${info.x.toFixed(2)}, ${info.y.toFixed(2)})`
    })));

    if (allScaffoldInfos.length === 0) {
      message.warning('在已识别的页面中没有找到有效的支架或阀门数据');
      return;
    }

    // 批量创建标注
    console.log('🏗️ 开始创建批量标注...');
    const newAnnotations = [];
    allScaffoldInfos.forEach((itemInfo, index) => {
      try {
        // 🚀 从pageCache获取页面信息
        const pageData = pageCache.getPageData(itemInfo.pageNumber);
        const pageWidth = pageSize?.width || pageData?.pageInfo?.page_width || 1190;
        const pageHeight = pageSize?.height || pageData?.pageInfo?.page_height || 841;
        
        // 坐标转换（与单页批量标注保持一致）
        const annotationX = (itemInfo.x * pageWidth) / scale;
        const annotationY = (itemInfo.y * pageHeight) / scale;
        
        // 验证坐标是否有效
        if (isNaN(annotationX) || isNaN(annotationY)) {
          const itemType = itemInfo.isValve ? '阀门' : '支架';
          console.warn(`⚠️ 跳过无效坐标的${itemType}: ${itemInfo.originalText}`);
          return;
        }

        const annotationPageSize = { width: pageWidth, height: pageHeight };
        const scaledFontSize = scaleAnnotationValue(annotationFontSize, annotationPageSize, 34);
        const scaledFrameSize = scaleAnnotationValue(annotationFrameSize || 56.7, annotationPageSize, 56.7);
        
        if (itemInfo.isValve) {
          // ========== 阀门标注 ==========
          console.log(`🔧 [全局] 创建阀门标注: "${itemInfo.originalText}" 页面${itemInfo.pageNumber} (图号:${itemInfo.drawingNumber}, 图纸页码:${itemInfo.drawingPageNumber}), 坐标(${annotationX.toFixed(2)}, ${annotationY.toFixed(2)})`);
          
          const valveAnnotation = {
            id: `valve-global-${itemInfo.pageNumber}-${Date.now()}-${index}`,
            type: 'text',
            startX: annotationX,
            startY: annotationY,
            endX: annotationX,
            endY: annotationY,
            text: itemInfo.originalText,            // 显示原始阀门编号
            page: itemInfo.pageNumber,
            color: '#FF0000',                       // 红色（与支架相同）
            borderShape: 'diamond',
            fontSize: scaledFontSize,
            frameSize: scaledFrameSize,
            ruleId: null,
            materialNumber: '',
            valveNumber: itemInfo.originalText,
            valveType: itemInfo.originalText.replace(/\d+/g, ''),
            mergedFrom: itemInfo.mergedFrom,
            drawingPageNumber: itemInfo.drawingPageNumber,
            isScaffoldAnnotation: false,
            isValveAnnotation: true,
            isGlobalBatch: true
          };
          
          newAnnotations.push(valveAnnotation);
          
        } else {
          // ========== 支架标注 ==========
          console.log(`🏗️ [全局] 创建支架标注: S${itemInfo.groupNumber} (${itemInfo.originalText}) 页面${itemInfo.pageNumber} (图号:${itemInfo.drawingNumber}, 图纸页码:${itemInfo.drawingPageNumber}), 坐标(${annotationX.toFixed(2)}, ${annotationY.toFixed(2)})`);
          
          const scaffoldAnnotation = {
            id: `group-scaffold-${itemInfo.pageNumber}-${itemInfo.groupNumber}`,
            type: 'text',
            startX: annotationX,
            startY: annotationY,
            endX: annotationX,
            endY: annotationY,
            text: `S${itemInfo.groupNumber}`,      // 按图号分组编号 S1, S2, S3...
            page: itemInfo.pageNumber,
            color: '#FF0000',                       // 红色
            borderShape: 'diamond',
            fontSize: scaledFontSize,
            frameSize: scaledFrameSize,
            ruleId: null,
            materialNumber: '',
            scaffoldNumber: itemInfo.originalText,
            simplifiedNumber: `S${itemInfo.groupNumber}`,
            drawingPageNumber: itemInfo.drawingPageNumber,
            scaffoldMatchSource: itemInfo.scaffoldMatchSource,
            supportMaterial: itemInfo.supportMaterial,
            supportMaterialDescription: itemInfo.supportMaterialDescription,
            isScaffoldAnnotation: true,
            isValveAnnotation: false,
            isGlobalBatch: true
          };
          
          newAnnotations.push(scaffoldAnnotation);
        }
      } catch (error) {
        const itemType = itemInfo.isValve ? '阀门' : '支架';
        console.error(`❌ 处理${itemType}标注时出错: ${itemInfo.originalText}`, error);
      }
    });

    // 创建批量撤销命令
    const command = createAnnotationCommand(
      `全局批量添加 ${totalScaffoldCount} 个支架和 ${totalValveCount} 个阀门标注（${recognizedPages.length} 页）`,
      () => {
        setAnnotations(prev => [...prev, ...newAnnotations]);
      },
      () => {
        const annotationIds = newAnnotations.map(ann => ann.id);
        setAnnotations(prev => prev.filter(ann => !annotationIds.includes(ann.id)));
      }
    );

    // 执行命令并添加到撤销系统
    console.log(`🎯 准备执行批量标注命令，将添加 ${newAnnotations.length} 个标注 (支架:${totalScaffoldCount}, 阀门:${totalValveCount})`);
    if (scope !== pageCache.scope) throw new Error('落图期间文档已切换，请重试');
    if (recognizedPages.some(page => revisions.get(String(page)) !== pageCache.revisions.get(String(page)))) {
      throw new Error('落图期间识别结果已改变，请重试');
    }
    undoRedoSystem.executeCommand(command);

    message.success(`已成功批量添加 ${totalScaffoldCount} 个支架和 ${totalValveCount} 个阀门标注，分布在 ${recognizedPages.length} 页`);
    console.log(`✅ 全局批量标注完成: 支架${totalScaffoldCount}个, 阀门${totalValveCount}个, 实际创建 ${newAnnotations.length} 个标注`);
      } catch (error) {
      message.error(`跨页落图未完成：${error.message}`);
    } finally {
      if (globalScaffoldTaskRef.current === scope) globalScaffoldTaskRef.current = null;
    }
  }, [pageCache, materialBindingRows, pageSize, scale, annotationFontSize, annotationFrameSize, createAnnotationCommand, undoRedoSystem]);

  // 监听全局批量标注事件
  useEffect(() => {
    const handleGlobalBatchAnnotation = (event) => {
      const { action } = event.detail;
      if (action === 'batchAddAllScaffoldAnnotations') {
        handleBatchAddAllScaffoldAnnotations();
      }
    };

    window.addEventListener('global-batch-annotation', handleGlobalBatchAnnotation);
    return () => {
      window.removeEventListener('global-batch-annotation', handleGlobalBatchAnnotation);
    };
  }, [handleBatchAddAllScaffoldAnnotations]);

  // 处理批量添加支架和阀门标注（单页）
  const handleBatchAddScaffoldAnnotations = useCallback((itemInfos, pageNumber) => {
    markAnnotationDraftDirty();
    const valveCount = itemInfos.filter(item => item.isValve).length;
    const scaffoldCount = itemInfos.length - valveCount;
    console.log(`🚀 批量添加标注: ${itemInfos.length} 项 (支架:${scaffoldCount}, 阀门:${valveCount}), 页码: ${pageNumber}`);
    
    // 🚀 从pageCache获取页面尺寸信息
    const pageData = pageCache.getPageData(pageNumber);
    
    console.log('🔍 批量标注 - 调试页面数据结构:', {
      pageNumber,
      pageData: pageData,
      hasPageInfo: !!pageData?.pageInfo,
      dataKeys: pageData ? Object.keys(pageData) : 'null',
      currentPageSize: pageSize
    });
    
    // 优先使用当前页面尺寸，如果没有则使用OCR数据中的页面信息，最后使用默认值
    const pageWidth = pageSize?.width || pageData?.pageInfo?.page_width || 1190;
    const pageHeight = pageSize?.height || pageData?.pageInfo?.page_height || 841;
    const annotationPageSize = { width: pageWidth, height: pageHeight };
    const scaledFontSize = scaleAnnotationValue(annotationFontSize, annotationPageSize, 34);
    const scaledFrameSize = scaleAnnotationValue(annotationFrameSize || 56.7, annotationPageSize, 56.7);
    
    console.log('📏 批量标注 - 使用的页面尺寸:', { width: pageWidth, height: pageHeight });
    
    // 分离支架和阀门
    const scaffoldItems = itemInfos.filter(item => !item.isValve);
    const valveItems = itemInfos.filter(item => item.isValve);
    
    // 对支架信息按编号排序（从小到大）
    const sortedScaffoldItems = [...scaffoldItems].sort((a, b) => {
      // 提取支架编号中的数字部分进行比较
      const getScaffoldNumber = (text) => {
        const match = text.match(/S-(\d+)/);
        return match ? parseInt(match[1], 10) : 0;
      };
      
      const numA = getScaffoldNumber(a.text);
      const numB = getScaffoldNumber(b.text);
      return numA - numB; // 从小到大排序
    });
    
    console.log('🔢 支架排序结果:', sortedScaffoldItems.map(s => s.text));
    
    // 显示编号对应关系
    const numberMapping = sortedScaffoldItems.map((scaffoldInfo, index) => ({
      simplified: `S${index + 1}`,
      original: scaffoldInfo.text
    }));
    console.log('📋 支架编号对应关系:', numberMapping);
    console.log('🔧 阀门信息:', valveItems.map(v => v.text));
    
    const newAnnotations = [];
    
    // 创建支架标注
    sortedScaffoldItems.forEach((scaffoldInfo, index) => {
      // 坐标转换：相对坐标 * 渲染后尺寸 / scale = 未缩放页面坐标
      const annotationX = (scaffoldInfo.x * pageWidth) / scale;
      const annotationY = (scaffoldInfo.y * pageHeight) / scale;
      
      // 生成简化编号 S1, S2, S3...
      const simplifiedNumber = `S${index + 1}`;
      
      const scaffoldAnnotation = {
        id: `scaffold-${pageNumber}-${Date.now()}-${index}`,
        type: 'text',
        startX: annotationX,
        startY: annotationY,
        endX: annotationX,
        endY: annotationY,
        text: simplifiedNumber,               // 显示简化编号 S1, S2, S3...
        page: pageNumber,
        color: '#FF0000',                     // 红色
        borderShape: 'diamond',
        fontSize: scaledFontSize,
        frameSize: scaledFrameSize,
        ruleId: null,
        materialNumber: '',
        scaffoldNumber: scaffoldInfo.text,    // 保存原始支架编号
        simplifiedNumber: simplifiedNumber,
        scaffoldMatchSource: scaffoldInfo.scaffoldMatchSource || '',
        supportMaterial: scaffoldInfo.supportMaterial || null,
        supportMaterialDescription: scaffoldInfo.supportMaterialDescription || '',
        isScaffoldAnnotation: true,
        isValveAnnotation: false,
        originalText: scaffoldInfo.originalText,
        isUploaded: false // 新批量添加的标注默认未上传
      };
      
      console.log(`🏗️ [App] 创建支架标注: "${simplifiedNumber}" (${scaffoldInfo.text}) at (${annotationX.toFixed(2)}, ${annotationY.toFixed(2)})`);
      newAnnotations.push(scaffoldAnnotation);
    });
    
    // 创建阀门标注
    valveItems.forEach((valveInfo, index) => {
      // 坐标转换：相对坐标 * 渲染后尺寸 / scale = 未缩放页面坐标
      const annotationX = (valveInfo.x * pageWidth) / scale;
      const annotationY = (valveInfo.y * pageHeight) / scale;
      
      const valveAnnotation = {
        id: `valve-${pageNumber}-${Date.now()}-${index}`,
        type: 'text',
        startX: annotationX,
        startY: annotationY,
        endX: annotationX,
        endY: annotationY,
        text: valveInfo.text,                 // 显示原始阀门编号（如 PDV6101）
        page: pageNumber,
        color: '#FF0000',                     // 红色（与支架相同）
        borderShape: 'diamond',
        fontSize: scaledFontSize,
        frameSize: scaledFrameSize,
        ruleId: null,
        materialNumber: '',
        valveNumber: valveInfo.text,          // 保存阀门编号
        valveType: valveInfo.text.replace(/\d+/g, ''), // 提取阀门类型（如 PDV）
        mergedFrom: valveInfo.mergedFrom,
        isScaffoldAnnotation: false,
        isValveAnnotation: true,
        originalText: valveInfo.originalText,
        isUploaded: false // 新批量添加的标注默认未上传
      };
      
      console.log(`🔧 [App] 创建阀门标注: "${valveInfo.text}" at (${annotationX.toFixed(2)}, ${annotationY.toFixed(2)})`);
      newAnnotations.push(valveAnnotation);
    });
    
    // 创建批量撤销命令
    const command = createAnnotationCommand(
      `批量添加 ${scaffoldCount} 个支架和 ${valveCount} 个阀门标注`,
      () => {
        setAnnotations(prev => [...prev, ...newAnnotations]);
      },
      () => {
        const annotationIds = newAnnotations.map(ann => ann.id);
        setAnnotations(prev => prev.filter(ann => !annotationIds.includes(ann.id)));
      }
    );
    
    // 执行命令并添加到撤销系统
    undoRedoSystem.executeCommand(command);
    
    message.success(`已批量添加 ${scaffoldCount} 个支架和 ${valveCount} 个阀门标注`);
    console.log(`✅ 已批量添加 ${scaffoldCount} 个支架和 ${valveCount} 个阀门标注在页面 ${pageNumber}`);
  }, [annotationFontSize, annotationFrameSize, createAnnotationCommand, undoRedoSystem, scale, pageCache, pageSize]);

  // 新增：批量添加普通标注的回调（用于焊点编号转标注）

  return {
    handleAddScaffoldAnnotation,
    handleBatchAddScaffoldAnnotations,
  };
}
