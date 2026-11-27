import { isFixedA3TenMmShape } from '../../utils/pageAnnotationScale';
import { getAnnotationFrameSize } from '../../utils/textRectangleFrame';
import { getSquareLeaderConnection } from '../../utils/squareLeaderConnection';
import { getPdfExportGeometry } from '../../utils/pdfExportGeometry';
import { getFixedA3TenMmFrameSize } from '../../utils/pageAnnotationScale';
import { formatSplitCircleTopText } from '../../utils/splitCircleTextUtils';
import { replacePdfAnnotationAttachment } from '../../utils/replacePdfAnnotationAttachment';
import { savePdfWithTimeBudget } from '../../utils/pdfSerialization';
import { isElectron } from '../../utils/platformDetect';
import { appendPdfDraftIdentity } from '../../utils/draftRecovery';
import { getAnnotationDraftUserKey } from '../../utils/annotationCloudDraftStore';
import { optimizePdfExport } from '../../utils/optimizePdfExport';
import { publishPdfExportProgress } from '../../utils/pdfExportProgress';
import { message } from 'antd';

// Each factory captures the current render values, matching the original App callbacks.
// Keep document ownership and draft refs with the caller; do not retain a singleton.
export function createAnnotatedPdfExporter({ annotationFrameSize, pdfArrayBuffer, pdfFile, annotations, currentPdfDraftInfoRef }) {
  const calculateAnnotationSize = (text, fontSize = 34, annotation = null) => { // 修改默认字体大小为34px
    text = String(text || '');
    const fixedA3Shape = isFixedA3TenMmShape(annotation?.borderShape);
    const baseFrameSize = getAnnotationFrameSize(annotation, annotationFrameSize || 56.7);

    // 计算文本的显示宽度（考虑中英文字符）
    const getTextWidth = (text, fontSize) => {
      // 中文字符宽度约为字号大小，英文字符约为字号的0.6倍
      let width = 0;
      for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (/[\u4e00-\u9fa5]/.test(char)) {
          // 中文字符
          width += fontSize;
        } else {
          // 英文字符和数字
          width += fontSize * 0.6;
        }
      }
      return width;
    };

    const textWidth = getTextWidth(text, fontSize);
    const textHeight = fontSize;
    const padding = 6; // 减小文本边距
    
    // 计算基于字体大小的基准尺寸（34px字体为基准，对角线约1cm）
    const baseFontSize = 34;
    const baseDiagonalLength = baseFrameSize; // 与PDFViewer保持一致，可自定义
    // 固定标注框大小，不随字体大小而改变
    const scaledDiagonalLength = baseDiagonalLength; // 固定为基准大小
    
    // 计算基于文本内容的最小尺寸需求（更保守的计算）
    const textRequiredWidth = textWidth + padding * 2;
    const textRequiredHeight = textHeight + padding * 2;
    
    // 只有当文本确实需要更大空间时才放大标注框
    // 使用更保守的计算方式，避免短文本导致标注框突然变大
    const textBasedRadius = Math.max(textRequiredWidth, textRequiredHeight) / 2;
    const textBasedDiagonalLength = textBasedRadius * 2;
    
    // 固定标注框尺寸，当文本长度大于等于2个字符时保持固定大小
     // 只有当文本长度小于2个字符且需要更大空间时才自适应放大
     const finalDiagonalLength = !fixedA3Shape && (text.length < 2 && textBasedDiagonalLength > scaledDiagonalLength)
       ? textBasedDiagonalLength 
       : scaledDiagonalLength;
    
    // 对于所有形状，外接圆直径等于对角线长度
    const circumscribedRadius = finalDiagonalLength / 2;
    
    // 圆形：半径就是外接圆半径
    const circleRadius = circumscribedRadius;
    
    // 菱形：从中心到顶点的距离等于外接圆半径
    const diamondRadius = circumscribedRadius;
    
    // 矩形：对角线长度等于finalDiagonalLength，所以半边长为对角线/2√2
    const rectangleHalfSide = finalDiagonalLength / (2 * Math.sqrt(2));

    // 长方形框：高度只随字号变化，宽度随实际文字长度自动扩展。
    // 留白保持紧凑，接近图纸中 F4 / F18 一类人工标注的效果。
    // 长方形框按实际文字宽度扩展；留出细小但足够的描边间距。
    const textRectangleFrameScale = Math.max(0.35, baseFrameSize / 56.7);
    const textRectangleWidth = Math.max(
      textWidth + 2,
      (textWidth + Math.max(2, fontSize * 0.18)) * textRectangleFrameScale
    );
    const textRectangleHeight = Math.max(
      fontSize * 1.02,
      fontSize * 1.1 * textRectangleFrameScale
    );
    
    // 水平线长度：与对角线长度相等
    const lineLength = finalDiagonalLength;
    
    return {
      circleRadius,
      diamondRadius,
      rectangleHalfSide,
      textRectangleWidth,
      textRectangleHeight,
      lineLength,
      diagonalLength: finalDiagonalLength // 用于验证
    };
  };

  // 计算引导线与标注框的最佳连接点 (与PDFViewer.js保持一致)
  const getAnnotationTextWidth = (text, fontSize) => {
    let width = 0;
    String(text || '').split('').forEach(char => {
      width += /[\u4e00-\u9fa5]/.test(char) ? fontSize : fontSize * 0.62;
    });
    return width;
  };

  const getPipeTagSize = (text, fontSize, annotation) => {
    const sizes = calculateAnnotationSize(text, fontSize, annotation);
    const base = sizes.diagonalLength || 56.7;
    const unitPerMm = base / 10;
    return {
      width: 23 * unitPerMm,
      height: 4 * unitPerMm,
      inset: Math.max(1.4, 0.45 * unitPerMm)
    };
  };

  const calculateConnectionPoint = (annotation, shapeType, shapeSize) => {
    if (!annotation.hasLeaderLine) return null;
    
    const dx = annotation.endX - annotation.startX;
    const dy = annotation.endY - annotation.startY;
    const length = Math.sqrt(dx * dx + dy * dy);
    
    if (length === 0) return { connectionX: annotation.endX, connectionY: annotation.endY };
    
    const unitX = dx / length;
    const unitY = dy / length;
    
    let connectionX, connectionY;
    
    switch (shapeType) {
      case 'circle':
      case 'split-circle':
      case 'shop-weld': // 车间焊缝使用圆形的连接逻辑
        connectionX = annotation.endX - unitX * shapeSize;
        connectionY = annotation.endY - unitY * shapeSize;
        break;
        
      case 'diamond':
      case 'field-weld': // 现场焊缝使用菱形的连接逻辑
        const vertices = [
          { x: annotation.endX, y: annotation.endY - shapeSize },
          { x: annotation.endX + shapeSize, y: annotation.endY },
          { x: annotation.endX, y: annotation.endY + shapeSize },
          { x: annotation.endX - shapeSize, y: annotation.endY }
        ];
        
        let closestVertex = vertices[0];
        let minDistance = Infinity;
        
        vertices.forEach(vertex => {
          const distanceToStart = Math.sqrt(
            Math.pow(vertex.x - annotation.startX, 2) + 
            Math.pow(vertex.y - annotation.startY, 2)
          );
          if (distanceToStart < minDistance) {
            minDistance = distanceToStart;
            closestVertex = vertex;
          }
        });
        
        connectionX = closestVertex.x;
        connectionY = closestVertex.y;
        break;
        
      case 'rectangle':
        ({ connectionX, connectionY } = getSquareLeaderConnection(annotation, shapeSize));
        break;

      case 'text-rectangle':
      case 'pipe-tag': {
        const tagWidth = shapeSize?.width || 120;
        const tagHeight = shapeSize?.height || 28;
        const angle = (Number(annotation.rotation) || 0) * Math.PI / 180;
        const toStartX = annotation.startX - annotation.endX;
        const toStartY = annotation.startY - annotation.endY;
        const localX = toStartX * Math.cos(-angle) - toStartY * Math.sin(-angle);
        const localY = toStartX * Math.sin(-angle) + toStartY * Math.cos(-angle);
        const localLength = Math.sqrt(localX * localX + localY * localY);
        if (!localLength) {
          connectionX = annotation.endX;
          connectionY = annotation.endY;
          break;
        }
        const localUnitX = localX / localLength;
        const localUnitY = localY / localLength;
        const tx = Math.abs(localUnitX) > 0.0001 ? (tagWidth / 2) / Math.abs(localUnitX) : Infinity;
        const ty = Math.abs(localUnitY) > 0.0001 ? (tagHeight / 2) / Math.abs(localUnitY) : Infinity;
        const t = Math.min(tx, ty);
        const hitX = localUnitX * t;
        const hitY = localUnitY * t;
        connectionX = annotation.endX + hitX * Math.cos(angle) - hitY * Math.sin(angle);
        connectionY = annotation.endY + hitX * Math.sin(angle) + hitY * Math.cos(angle);
        break;
      }
        
      default:
        connectionX = annotation.endX - unitX * shapeSize;
        connectionY = annotation.endY - unitY * shapeSize;
    }
    
    return { connectionX, connectionY };
  };

  // 生成带标注的PDF字节数据（供保存和导出共用）
  // includeImageAnnotations: 是否包含图像标注
  // saveMetadata: 是否保存元数据（默认true，导出PDF时应为false避免重复）
  const generateAnnotatedPDFBytes = async (includeImageAnnotations = true, saveMetadata = true, onProgress, output = 'bytes') => {
      onProgress?.({ phase: 'loading' });
      // 使用pdf-lib库处理PDF文件
      const { PDFDocument, rgb } = window.PDFLib;
      
      // 获取原始PDF文档的ArrayBuffer
      // 优先使用保存的ArrayBuffer，避免重新读取文件导致权限问题
      let arrayBuffer;
      if (pdfArrayBuffer) {
        // 优先使用保存的ArrayBuffer
        // ⚠️ 重要：创建ArrayBuffer的副本，避免detached错误
        arrayBuffer = pdfArrayBuffer.slice(0);
        console.log('✅ 使用已缓存的PDF内容（副本）');
      } else if (typeof pdfFile === 'string') {
        // 如果pdfFile是URL，需要先获取ArrayBuffer
        console.log('📥 从URL获取PDF内容');
        const response = await fetch(pdfFile);
        arrayBuffer = await response.arrayBuffer();
      } else if (pdfFile instanceof File) {
        // 如果pdfFile是File对象（云盘文件可能导致引用失效）
        console.log('📥 从File对象读取PDF内容');
        try {
          arrayBuffer = await pdfFile.arrayBuffer();
        } catch (fileReadError) {
          console.error('❌ File对象读取失败（文件引用已失效）:', fileReadError);
          throw new Error('无法读取PDF文件：文件引用已失效。这通常发生在云盘同步、文件被移动或多次保存后。请重新打开PDF文件（Ctrl+O）。');
        }
      } else if (pdfFile instanceof ArrayBuffer) {
        // 如果已经是ArrayBuffer，创建副本
        arrayBuffer = pdfFile.slice(0);
      } else {
        throw new Error('不支持的PDF文件格式');
      }
      
      // 加载原始PDF文档
      const loadOptions = { updateMetadata: false };
      if (window.PDFLib.ParseSpeeds?.Fastest) {
        loadOptions.parseSpeed = window.PDFLib.ParseSpeeds.Fastest;
      }
      let pdfDoc = await PDFDocument.load(arrayBuffer, loadOptions);
      onProgress?.({ phase: 'loaded' });
      
      // 移除签名相关内容以避免Adobe显示红叉
      try {
        // 方法1: 移除表单中的签名字段
        const form = pdfDoc.getForm();
        const fields = form.getFields();
        
        fields.forEach(field => {
          try {
            const fieldName = field.getName();
            if (field.constructor.name === 'PDFSignature' || 
                fieldName.toLowerCase().includes('signature') ||
                fieldName.toLowerCase().includes('sign')) {
              console.log('🗑️ 移除签名字段:', fieldName);
              form.removeField(field);
            }
          } catch (fieldError) {
            // 忽略单个字段处理错误
          }
        });
        
        // 方法2: 清除PDF元数据中的签名信息
        pdfDoc.setTitle(pdfDoc.getTitle() || '');
        pdfDoc.setSubject(pdfDoc.getSubject() || '');
        pdfDoc.setKeywords([]);
        
        console.log('✅ 签名相关内容清理完成');
        
      } catch (error) {
        console.log('ℹ️ 无签名内容需要清理或清理失败:', error.message);
      }
      
      const pages = pdfDoc.getPages();
      const numPages = pages.length;
      
      // 只有在需要图像标注时才进行渲染（为其他工具显示）
      if (includeImageAnnotations && annotations.length > 0) {
        // Pre-index once. Filtering the complete annotation array for every
        // PDF page became expensive on large annotated documents.
        const annotationsByPage = new Map();
        annotations.forEach(annotation => {
          const pageNumber = Number(annotation?.page);
          if (!Number.isFinite(pageNumber)) return;
          if (!annotationsByPage.has(pageNumber)) annotationsByPage.set(pageNumber, []);
          annotationsByPage.get(pageNumber).push(annotation);
        });
        const pagesWithAnnotations = new Set(annotationsByPage.keys());
        const totalExportPages = pages.filter((_, index) => pagesWithAnnotations.has(index + 1)).length;
        let completedExportPages = 0;
        onProgress?.({ phase: 'rendering', completedPages: 0, totalPages: totalExportPages });
        const canvasToPngBytes = canvas => new Promise((resolve, reject) => {
          canvas.toBlob(async blob => {
            if (!blob) {
              reject(new Error('标注PNG生成失败'));
              return;
            }
            try {
              resolve(new Uint8Array(await blob.arrayBuffer()));
            } catch (error) {
              reject(error);
            }
          }, 'image/png');
        });
        // 性能日志：只在需要时启用
        // console.log(`📊 共 ${numPages} 页，其中 ${pagesWithAnnotations.size} 页包含标注`);
        
        // 🚀 性能优化：只处理有标注的页面
        const t0 = performance.now();
        let lastMainThreadYieldAt = t0;
        for (let i = 0; i < numPages; i++) {
          const pageIndex = i;
          const pageNum = i + 1; // 页码从1开始
          
          // 跳过没有标注的页面
          if (!pagesWithAnnotations.has(pageNum)) {
            continue;
          }
          
          // 获取该页的标注
          const pageAnnotations = annotationsByPage.get(pageNum) || [];
          
          if (pageAnnotations.length > 0) {
          // 创建标注层canvas，尺寸与PDF页面完全匹配
            const page = pages[pageIndex];
            const { width: pdfWidth, height: pdfHeight } = page.getSize();
            const rawCropBox = typeof page.getCropBox === 'function' ? page.getCropBox() : null;
            const exportBox = rawCropBox && rawCropBox.width > 0 && rawCropBox.height > 0
              ? rawCropBox
              : { x: 0, y: 0, width: pdfWidth, height: pdfHeight };
            const exportWidth = exportBox.width;
            const exportHeight = exportBox.height;
            const { userUnit, rotationDegrees, coordinateScale } = getPdfExportGeometry(page, window.PDFLib);
            const coordinateScaleX = coordinateScale;
            const coordinateScaleY = coordinateScale;

            const annotCanvas = document.createElement('canvas');
            // 高分辨率Canvas：使用2倍分辨率提升图像质量
            const canvasScale = 2; // 提高Canvas分辨率
            annotCanvas.width = exportWidth * canvasScale;
            annotCanvas.height = exportHeight * canvasScale;
            const annotContext = annotCanvas.getContext('2d');
            
            // 缩放Canvas上下文以匹配高分辨率
            annotContext.scale(canvasScale, canvasScale);

            // 设置高质量渲染
            annotContext.imageSmoothingEnabled = true;
            annotContext.imageSmoothingQuality = 'high';
            annotContext.textRenderingOptimization = 'optimizeQuality';
            annotContext.lineCap = 'round';
            annotContext.lineJoin = 'round';

            // Electron环境特定优化
            const isElectron = !!(window.electronAPI);
            const fontFamily = 'sans-serif'; // 统一使用sans-serif，确保两端一致
            if (isElectron) {
              // Electron环境下的额外渲染优化
              annotContext.textRenderingOptimization = 'optimizeQuality';
              // 移除日志以提升性能
            }

            // 检测页面旋转角度
            // PDF.js viewport scale includes UserUnit for positions and sizes.

        const getVerticalCenterY = (baseY, fontSize) => {
          // Canvas的 textBaseline='middle' 经常不够精确
          // 手动调整以匹配SVG的 dominantBaseline='central' 效果
          return baseY + fontSize * 0.1; // 向下微调，通常需要字体大小的10%
        };

          // 高质量文字渲染函数（支持旋转）
          const renderHighQualityText = (context, text, x, y, fontSize, color, fontFamily, rotation = 0, verticalCenterOffsetRatio = 0.1) => {
          context.save(); // 保存当前状态

          // 如果需要旋转文字
          if (rotation !== 0) {
            context.translate(x, y); // 移动到文字位置
            context.rotate(rotation * Math.PI / 180); // 旋转（角度转弧度）
            // 重置坐标，因为已经translate了
            x = 0;
            y = 0;
          }

          context.fillStyle = color;
          context.font = `500 ${fontSize}px ${fontFamily}`;
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          // 启用高质量文字渲染
          context.textRenderingOptimization = 'optimizeQuality';
          context.fontKerning = 'auto';
          context.fontVariantCaps = 'normal';
          const correctedY = y + fontSize * verticalCenterOffsetRatio;
          context.fillText(text, x, correctedY);

          context.restore(); // 恢复状态
        };

        // 管段号的双线框高度很小。编辑态 SVG 与导出 Canvas 对同一字体的字形高度
        // 并不完全一致，不能再使用固定字号和经验偏移；按 Canvas 实测边界缩放并居中。
        const renderFittedPipeTagText = (context, text, fontSize, color, fontFamily, innerWidth, innerHeight) => {
          const safeText = String(text || '');
          const maxWidth = Math.max(1, innerWidth - 1.2);
          const maxHeight = Math.max(1, innerHeight - 1.2);
          let fittedSize = fontSize;
          let metrics;

          const measure = () => {
            context.font = `500 ${fittedSize}px ${fontFamily}`;
            metrics = context.measureText(safeText);
            const ascent = Number(metrics.actualBoundingBoxAscent) || fittedSize * 0.78;
            const descent = Number(metrics.actualBoundingBoxDescent) || fittedSize * 0.22;
            return {
              width: Number(metrics.width) || 0,
              ascent,
              descent,
              height: ascent + descent
            };
          };

          let bounds = measure();
          const widthRatio = bounds.width > 0 ? maxWidth / bounds.width : 1;
          const heightRatio = bounds.height > 0 ? maxHeight / bounds.height : 1;
          const fitRatio = Math.min(1, widthRatio, heightRatio);
          if (fitRatio < 1) {
            fittedSize = Math.max(1, fittedSize * fitRatio);
            bounds = measure();
          }

          context.fillStyle = color;
          context.textAlign = 'center';
          context.textBaseline = 'alphabetic';
          // actualBoundingBox 的基线坐标：center + (ascent - descent) / 2 才是视觉居中。
          const baselineY = (bounds.ascent - bounds.descent) / 2;
          context.fillText(safeText, 0, baselineY);
        };

        const renderSplitCircleAnnotation = (context, {
          x,
          y,
          radius,
          topText,
          bottomText,
          topFontSize,
          bottomFontSize,
          color,
          fontFamily,
          rotation = 0,
          lineWidth = 2
        }) => {
          context.save();
          context.translate(x, y);
          if (rotation !== 0) {
            context.rotate(rotation * Math.PI / 180);
          }

          context.beginPath();
          context.arc(0, 0, radius, 0, 2 * Math.PI);
          context.fillStyle = 'transparent';
          context.fill();
          context.strokeStyle = color;
          context.lineWidth = lineWidth;
          context.stroke();

          context.beginPath();
          context.moveTo(-radius * 0.86, 0);
          context.lineTo(radius * 0.86, 0);
          context.stroke();

          context.fillStyle = color;
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.textRenderingOptimization = 'optimizeQuality';
          context.fontKerning = 'auto';
          const textOffset = radius * 0.42;

          if (topText) {
            context.font = `500 ${topFontSize}px ${fontFamily}`;
            context.fillText(topText, 0, getVerticalCenterY(-textOffset, topFontSize));
          }

          if (bottomText) {
            context.font = `500 ${bottomFontSize}px ${fontFamily}`;
            context.fillText(bottomText, 0, getVerticalCenterY(textOffset, bottomFontSize));
          }

          context.restore();
        };

        // 高质量渲染标注
            pageAnnotations.forEach((annotation, index) => {

              
              // 解析颜色
              const color = annotation.color || '#FF0000';
              
              // 处理文字缩放逻辑
              let fontSize = annotation.fontSize || 34; // 与PDFViewer.js保持一致的默认值
              let displayText = annotation.text || '';
              // 圆形和菱形标注不采用项目自定义框尺寸。标注坐标使用
              // 2x PDF 坐标系，因此这里保存的直径/对角线在整页适配到
              // A3打印后严格等于10mm。
              const annotationForSizing = isFixedA3TenMmShape(annotation.borderShape)
                ? {
                    ...annotation,
                    frameSize: getFixedA3TenMmFrameSize({ width: exportWidth * userUnit, height: exportHeight * userUnit })
                  }
                : annotation;
              
              // 长方形框依靠框宽适配文字，不按字符数量改变字号。
               if (annotation.borderShape !== 'text-rectangle' && displayText.length >= 2) {
                 // 根据字符数量动态调整字体大小
                 if (displayText.length === 2) {
                     fontSize = Math.max(Math.round(fontSize * 0.85), 12); // 缩小到85%，最小12px
                   } else if (displayText.length === 3) {
                     fontSize = Math.max(Math.round(fontSize * 0.70), 12); // 缩小到70%，最小12px
                 } else if (displayText.length === 4) {
                    fontSize = Math.max(Math.round(fontSize * 0.50), 12); // 缩小到50%，最小12px
                 } else if (displayText.length >= 5) {
                   fontSize = Math.max(Math.round(fontSize * 0.40), 10); // 缩小到40%，最小10px
                 }

               }
          
          // 坐标转换：将查看器坐标转换为PDF坐标
          let scaledX = annotation.startX * coordinateScaleX;
          let scaledY = annotation.startY * coordinateScaleY;
          let scaledEndX = annotation.endX * coordinateScaleX;
          let scaledEndY = annotation.endY * coordinateScaleY;

          // 处理页面旋转：根据旋转角度调整坐标
          // 注意：pdfWidth和pdfHeight是PDF页面的原始尺寸（不受旋转影响）
          if (rotationDegrees === 180) {
            // 180度旋转：坐标需要相对于页面中心进行镜像
            const centerX = exportWidth / 2;
            const centerY = exportHeight / 2;

            // 镜像变换：(x, y) -> (2*centerX - x, 2*centerY - y)
            scaledX = 2 * centerX - scaledX;
            scaledY = 2 * centerY - scaledY;
            scaledEndX = 2 * centerX - scaledEndX;
            scaledEndY = 2 * centerY - scaledEndY;

          } else if (rotationDegrees === 90) {
            // 90度顺时针旋转：(x, y) -> (y, height - x)
            // 修复：使用PDF原始高度而非宽度进行变换
            const tempX = scaledX;
            const tempEndX = scaledEndX;
            scaledX = scaledY;
            scaledY = exportHeight - tempX;
            scaledEndX = scaledEndY;
            scaledEndY = exportHeight - tempEndX;

          } else if (rotationDegrees === 270) {
            // 270度顺时针旋转（90度逆时针）：(x, y) -> (width - y, x)
            // 修复：使用PDF原始宽度进行变换
            const tempX = scaledX;
            const tempEndX = scaledEndX;
            scaledX = exportWidth - scaledY;
            scaledY = tempX;
            scaledEndX = exportWidth - scaledEndY;
            scaledEndY = tempEndX;

          }
          // 使用平均缩放比例来保持字体比例
          const avgCoordinateScale = (coordinateScaleX + coordinateScaleY) / 2;
          // 根据字符数量和字母检测确定PDF导出时的字体缩放比例
          let pdfFontScale = 1.0; // 默认不缩放
          const hasLetter = /[a-zA-Z]/.test(displayText); // 检测是否包含字母
          
          if (annotation.borderShape !== 'text-rectangle' && hasLetter) {
             // 包含字母的情况
             if (displayText.length === 2) {
               pdfFontScale = 0.92; // 2个字符且包含字母，缩小到92%
             } else if (displayText.length === 3) {
               pdfFontScale = 0.88; // 3个字符且包含字母，缩小到88%
             }
             // 4个及以上字符且包含字母，不缩放(保持pdfFontScale = 1.0)
           }
          // 不包含字母的情况保持默认不缩放(pdfFontScale = 1.0)
          // 使用平均缩放比例来保持字体比例
          const scaledFontSize = fontSize * avgCoordinateScale * pdfFontScale; // 使用处理后的fontSize和PDF缩放比例

              // 计算标注位置
              let textX, textY;
              if (annotation.hasLeaderLine) {
            textX = scaledEndX;
            textY = scaledEndY;
                
                // 使用精确的连接点计算逻辑 (与PDFViewer.js一致)
                const shapeType = annotation.borderShape;
                let shapeSizeForConnection;
                const sizes = calculateAnnotationSize(displayText, fontSize, annotationForSizing); // 使用原始fontSize计算
                switch (shapeType) {
                  case 'circle':
                  case 'split-circle':
                  case 'shop-weld':
                    shapeSizeForConnection = sizes.circleRadius; // 不应用coordinateScale
                    break;
                  case 'diamond':
                  case 'field-weld':
                    shapeSizeForConnection = sizes.diamondRadius; // 不应用coordinateScale
                    break;
                  case 'rectangle':
                    shapeSizeForConnection = sizes.rectangleHalfSide; // 与实际绘制半边长一致
                    break;
                  case 'text-rectangle':
                    shapeSizeForConnection = {
                      width: sizes.textRectangleWidth,
                      height: sizes.textRectangleHeight
                    };
                    break;
                  case 'pipe-tag':
                    shapeSizeForConnection = getPipeTagSize(displayText, fontSize, annotation);
                    break;
                  default:
                    shapeSizeForConnection = sizes.circleRadius; // 不应用coordinateScale
                }

                const connection = calculateConnectionPoint(
                  annotation, 
                  shapeType, 
                  shapeSizeForConnection
                );
                
                // 只有在成功计算出连接点时才绘制引导线
                if (connection) {
                  let scaledConnectionX = connection.connectionX * coordinateScaleX;
                  let scaledConnectionY = connection.connectionY * coordinateScaleY;

                  // 对引导线连接点也应用旋转变换（与标注点变换保持一致）
                  if (rotationDegrees === 180) {
                    const centerX = exportWidth / 2;
                    const centerY = exportHeight / 2;
                    scaledConnectionX = 2 * centerX - scaledConnectionX;
                    scaledConnectionY = 2 * centerY - scaledConnectionY;
                  } else if (rotationDegrees === 90) {
                    // 90度旋转变换：与标注点变换保持一致
                    const tempX = scaledConnectionX;
                    scaledConnectionX = scaledConnectionY;
                    scaledConnectionY = exportHeight - tempX;
                  } else if (rotationDegrees === 270) {
                    // 270度旋转变换：与标注点变换保持一致
                    const tempX = scaledConnectionX;
                    scaledConnectionX = exportWidth - scaledConnectionY;
                    scaledConnectionY = tempX;
                  }

                  // 绘制引导线
                  annotContext.beginPath();
                  annotContext.lineWidth = 2 * avgCoordinateScale;
                  annotContext.strokeStyle = color;
                  annotContext.moveTo(scaledX, scaledY);
                  annotContext.lineTo(scaledConnectionX, scaledConnectionY); // 连接到精确计算的点
                  annotContext.stroke();
                }
                
                // 绘制起点小圆点
                annotContext.beginPath();
                annotContext.arc(scaledX, scaledY, 1 * avgCoordinateScale, 0, 2 * Math.PI);
                annotContext.fillStyle = color;
                annotContext.fill();
              } else {
            textX = scaledX;
            textY = scaledY;
              }
              
          // 计算标注尺寸（统一计算，避免重复）
          const sizes = calculateAnnotationSize(displayText, fontSize, annotationForSizing);
          

          
          // 根据边框形状渲染标注
          if (annotation.borderShape === 'circle') {
            // 圆形边框
            const radius = sizes.circleRadius * avgCoordinateScale;
                
            annotContext.beginPath();
            annotContext.arc(textX, textY, radius, 0, 2 * Math.PI);
            annotContext.fillStyle = 'transparent';
            annotContext.fill();
            annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale; // 线条粗细与PDFViewer保持一致
            annotContext.stroke();
            
            // 文本 - 使用高质量字体渲染
            renderHighQualityText(annotContext, displayText, textX, textY, scaledFontSize, color, fontFamily, -rotationDegrees);
            
          } else if (annotation.borderShape === 'split-circle') {
            const radius = sizes.circleRadius * avgCoordinateScale;
            const topText = formatSplitCircleTopText(annotation.topText, annotation.jointTypeText);
            const defaultSplitFontSize = Math.max(scaledFontSize * 0.72, 6 * avgCoordinateScale);
            const topSplitFontSize = annotation.topFontSize
              ? annotation.topFontSize * avgCoordinateScale * pdfFontScale
              : 16 * avgCoordinateScale * pdfFontScale;
            const bottomSplitFontSize = annotation.bottomFontSize
              ? annotation.bottomFontSize * avgCoordinateScale * pdfFontScale
              : defaultSplitFontSize;
            renderSplitCircleAnnotation(annotContext, {
              x: textX,
              y: textY,
              radius,
              topText,
              bottomText: displayText,
              topFontSize: topSplitFontSize,
              bottomFontSize: bottomSplitFontSize,
              color,
              fontFamily,
              rotation: -rotationDegrees,
              lineWidth: 2 * avgCoordinateScale
            });

          } else if (annotation.borderShape === 'field-weld') {
            // 现场焊缝：菱形 + 两根平行线
            const diamondRadius = sizes.diamondRadius * avgCoordinateScale;
            const diagonalLength = sizes.diagonalLength * avgCoordinateScale;
            const weldLineOffset = diagonalLength * 0.12;
            const diamondWidthAtOffset = diamondRadius - Math.abs(weldLineOffset);
            const weldLineLength = diamondWidthAtOffset * 2;
            
            // 菱形边框（菱形不需要旋转，在各个角度看起来都一样）
                   annotContext.beginPath();
            annotContext.moveTo(textX, textY - diamondRadius);
            annotContext.lineTo(textX + diamondRadius, textY);
            annotContext.lineTo(textX, textY + diamondRadius);
            annotContext.lineTo(textX - diamondRadius, textY);
                   annotContext.closePath();
                   annotContext.fillStyle = 'transparent';
                   annotContext.fill();
                   annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale; // 线条粗细与PDFViewer保持一致
                   annotContext.stroke();
                   
            // 平行线 - 根据页面旋转调整方向
            // 计算旋转后的线条偏移坐标
            let offsetX1, offsetY1, offsetX2, offsetY2;
            let lengthX1, lengthY1, lengthX2, lengthY2;
            
            if (rotationDegrees === 0) {
              // 0度：水平平行线
              offsetX1 = 0; offsetY1 = -weldLineOffset; // 上线偏移
              offsetX2 = 0; offsetY2 = weldLineOffset;  // 下线偏移
              lengthX1 = lengthX2 = weldLineLength / 2; // 水平长度的一半
              lengthY1 = lengthY2 = 0; // 垂直长度为0
            } else if (rotationDegrees === 90) {
              // 90度：垂直平行线
              offsetX1 = weldLineOffset; offsetY1 = 0;  // 右线偏移
              offsetX2 = -weldLineOffset; offsetY2 = 0; // 左线偏移
              lengthX1 = lengthX2 = 0; // 水平长度为0
              lengthY1 = lengthY2 = weldLineLength / 2; // 垂直长度的一半
            } else if (rotationDegrees === 180) {
              // 180度：水平平行线（反向）
              offsetX1 = 0; offsetY1 = weldLineOffset;  // 下线偏移
              offsetX2 = 0; offsetY2 = -weldLineOffset; // 上线偏移
              lengthX1 = lengthX2 = weldLineLength / 2; // 水平长度的一半
              lengthY1 = lengthY2 = 0; // 垂直长度为0
            } else if (rotationDegrees === 270) {
              // 270度：垂直平行线（反向）
              offsetX1 = -weldLineOffset; offsetY1 = 0; // 左线偏移
              offsetX2 = weldLineOffset; offsetY2 = 0;  // 右线偏移
              lengthX1 = lengthX2 = 0; // 水平长度为0
              lengthY1 = lengthY2 = weldLineLength / 2; // 垂直长度的一半
            }
            
                   annotContext.beginPath();
            // 第一条平行线
            annotContext.moveTo(textX + offsetX1 - lengthX1, textY + offsetY1 - lengthY1);
            annotContext.lineTo(textX + offsetX1 + lengthX1, textY + offsetY1 + lengthY1);
            // 第二条平行线
            annotContext.moveTo(textX + offsetX2 - lengthX2, textY + offsetY2 - lengthY2);
            annotContext.lineTo(textX + offsetX2 + lengthX2, textY + offsetY2 + lengthY2);
                   annotContext.stroke();
            
            // 文本 - 使用高质量字体渲染（现场焊缝字体稍小）
            const fieldWeldFontSize = scaledFontSize * 0.9; // 现场焊缝字体缩小到90%
            // 根据页面旋转角度调整文本偏移方向
            const baseOffset = weldLineOffset * 0.6 + (11 * avgCoordinateScale);
            let finalTextX = textX;
            let finalTextY = textY;
            
            if (rotationDegrees === 0) {
              // 0度：文本在平行线上方
              finalTextY = textY - baseOffset;
            } else if (rotationDegrees === 90) {
              // 90度：文本在平行线左侧
              finalTextX = textX - baseOffset;
            } else if (rotationDegrees === 180) {
              // 180度：文本在平行线下方
              finalTextY = textY + baseOffset;
            } else if (rotationDegrees === 270) {
              // 270度：文本在平行线右侧
              finalTextX = textX + baseOffset;
            }
            
            renderHighQualityText(annotContext, displayText, finalTextX, finalTextY, fieldWeldFontSize, color, fontFamily, -rotationDegrees);
            
          } else if (annotation.borderShape === 'shop-weld') {
            // 车间焊缝：圆形 + 两根平行线
            const circleRadius = sizes.circleRadius * avgCoordinateScale;
            const diagonalLength = sizes.diagonalLength * avgCoordinateScale;
            const weldLineOffset = diagonalLength * 0.12;
            const intersectionDistance = Math.sqrt(circleRadius * circleRadius - weldLineOffset * weldLineOffset);
            const weldLineLength = intersectionDistance * 2;
            
            // 圆形边框（圆形不需要旋转）
                   annotContext.beginPath();
            annotContext.arc(textX, textY, circleRadius, 0, 2 * Math.PI);
                   annotContext.fillStyle = 'transparent';
                   annotContext.fill();
                   annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale; // 线条粗细与PDFViewer保持一致
                   annotContext.stroke();
                   
            // 平行线 - 根据页面旋转调整方向
            // 计算旋转后的线条偏移坐标
            let offsetX1, offsetY1, offsetX2, offsetY2;
            let lengthX1, lengthY1, lengthX2, lengthY2;
            
            if (rotationDegrees === 0) {
              // 0度：水平平行线
              offsetX1 = 0; offsetY1 = -weldLineOffset; // 上线偏移
              offsetX2 = 0; offsetY2 = weldLineOffset;  // 下线偏移
              lengthX1 = lengthX2 = weldLineLength / 2; // 水平长度的一半
              lengthY1 = lengthY2 = 0; // 垂直长度为0
            } else if (rotationDegrees === 90) {
              // 90度：垂直平行线
              offsetX1 = weldLineOffset; offsetY1 = 0;  // 右线偏移
              offsetX2 = -weldLineOffset; offsetY2 = 0; // 左线偏移
              lengthX1 = lengthX2 = 0; // 水平长度为0
              lengthY1 = lengthY2 = weldLineLength / 2; // 垂直长度的一半
            } else if (rotationDegrees === 180) {
              // 180度：水平平行线（反向）
              offsetX1 = 0; offsetY1 = weldLineOffset;  // 下线偏移
              offsetX2 = 0; offsetY2 = -weldLineOffset; // 上线偏移
              lengthX1 = lengthX2 = weldLineLength / 2; // 水平长度的一半
              lengthY1 = lengthY2 = 0; // 垂直长度为0
            } else if (rotationDegrees === 270) {
              // 270度：垂直平行线（反向）
              offsetX1 = -weldLineOffset; offsetY1 = 0; // 左线偏移
              offsetX2 = weldLineOffset; offsetY2 = 0;  // 右线偏移
              lengthX1 = lengthX2 = 0; // 水平长度为0
              lengthY1 = lengthY2 = weldLineLength / 2; // 垂直长度的一半
            }
            
                   annotContext.beginPath();
            // 第一条平行线
            annotContext.moveTo(textX + offsetX1 - lengthX1, textY + offsetY1 - lengthY1);
            annotContext.lineTo(textX + offsetX1 + lengthX1, textY + offsetY1 + lengthY1);
            // 第二条平行线
            annotContext.moveTo(textX + offsetX2 - lengthX2, textY + offsetY2 - lengthY2);
            annotContext.lineTo(textX + offsetX2 + lengthX2, textY + offsetY2 + lengthY2);
                   annotContext.stroke();
            
            // 文本 - 使用高质量字体渲染（车间焊缝字体稍小）
            const shopWeldFontSize = scaledFontSize * 0.8; // 车间焊缝字体缩小到80%
            // 根据页面旋转角度调整文本偏移方向
            const baseOffset = weldLineOffset * 0.6 + (13 * avgCoordinateScale);
            let finalTextX = textX;
            let finalTextY = textY;
            
            if (rotationDegrees === 0) {
              // 0度：文本在平行线上方
              finalTextY = textY - baseOffset;
            } else if (rotationDegrees === 90) {
              // 90度：文本在平行线左侧
              finalTextX = textX - baseOffset;
            } else if (rotationDegrees === 180) {
              // 180度：文本在平行线下方
              finalTextY = textY + baseOffset;
            } else if (rotationDegrees === 270) {
              // 270度：文本在平行线右侧
              finalTextX = textX + baseOffset;
            }
            
            renderHighQualityText(annotContext, displayText, finalTextX, finalTextY, shopWeldFontSize, color, fontFamily, -rotationDegrees);
                
          } else if (annotation.borderShape === 'diamond') {
            // 菱形边框
            const diamondRadius = sizes.diamondRadius * avgCoordinateScale;
                
                annotContext.beginPath();
            annotContext.moveTo(textX, textY - diamondRadius);
            annotContext.lineTo(textX + diamondRadius, textY);
            annotContext.lineTo(textX, textY + diamondRadius);
            annotContext.lineTo(textX - diamondRadius, textY);
            annotContext.closePath();
                annotContext.fillStyle = 'transparent';
                annotContext.fill();
                annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale; // 线条粗细与PDFViewer保持一致
                annotContext.stroke();
                
                // 文本 - 使用高质量字体渲染
                renderHighQualityText(annotContext, displayText, textX, textY, scaledFontSize, color, fontFamily, -rotationDegrees);
                
          } else if (annotation.borderShape === 'rectangle') {
            // 矩形边框
            const rectangleHalfSide = sizes.rectangleHalfSide * avgCoordinateScale;
                 
                 annotContext.beginPath();
            annotContext.rect(textX - rectangleHalfSide, textY - rectangleHalfSide, rectangleHalfSide * 2, rectangleHalfSide * 2);
                 annotContext.fillStyle = 'transparent';
                 annotContext.fill();
                 annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale; // 线条粗细与PDFViewer保持一致
                 annotContext.stroke();
                 
            // 文本 - 使用高质量字体渲染
            renderHighQualityText(annotContext, displayText, textX, textY, scaledFontSize, color, fontFamily, -rotationDegrees);

          } else if (annotation.borderShape === 'text-rectangle') {
            const boxWidth = sizes.textRectangleWidth * avgCoordinateScale;
            const boxHeight = sizes.textRectangleHeight * avgCoordinateScale;
            // 坐标已从旋转后的查看器转换回原 PDF 坐标。长方形不是正方形，
            // 因此必须连同文字一起反向旋转页面角度；只转换中心坐标会造成 90° 偏转。
            const rectangleRotation = -rotationDegrees;
            annotContext.save();
            annotContext.translate(textX, textY);
            if (rectangleRotation !== 0) {
              annotContext.rotate(rectangleRotation * Math.PI / 180);
            }
            annotContext.beginPath();
            annotContext.rect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight);
            annotContext.fillStyle = 'transparent';
            annotContext.fill();
            annotContext.strokeStyle = color;
            annotContext.lineWidth = 2 * avgCoordinateScale;
            annotContext.stroke();

            renderHighQualityText(annotContext, displayText, 0, 0, scaledFontSize, color, fontFamily, 0);
            annotContext.restore();
                
          } else if (annotation.borderShape === 'pipe-tag') {
            const tag = getPipeTagSize(displayText, fontSize, annotation);
            const tagWidth = tag.width * avgCoordinateScale;
            const tagHeight = tag.height * avgCoordinateScale;
            const tagInset = tag.inset * avgCoordinateScale;
            const tagX = textX - tagWidth / 2;
            const tagY = textY - tagHeight / 2;
            const tagRotation = (Number(annotation.rotation) || 0) - rotationDegrees;
            
            annotContext.save();
            annotContext.translate(textX, textY);
            annotContext.rotate(tagRotation * Math.PI / 180);
            annotContext.beginPath();
            annotContext.rect(-tagWidth / 2, -tagHeight / 2, tagWidth, tagHeight);
            annotContext.fillStyle = 'transparent';
            annotContext.fill();
            annotContext.strokeStyle = color;
            annotContext.lineWidth = Math.max(1, 1.5 * avgCoordinateScale);
            annotContext.stroke();
            
            annotContext.beginPath();
            annotContext.rect(
              -tagWidth / 2 + tagInset,
              -tagHeight / 2 + tagInset,
              tagWidth - tagInset * 2,
              tagHeight - tagInset * 2
            );
            annotContext.strokeStyle = color;
            annotContext.lineWidth = Math.max(0.75, 0.9 * avgCoordinateScale);
            annotContext.stroke();
            
            renderFittedPipeTagText(
              annotContext,
              displayText,
              scaledFontSize,
              color,
              fontFamily,
              tagWidth - tagInset * 2,
              tagHeight - tagInset * 2
            );
            annotContext.restore();
                
              } else {
                // 普通文本标注 - 使用高质量字体渲染
                renderHighQualityText(annotContext, displayText, textX, textY, scaledFontSize, color, 'sans-serif', -rotationDegrees);
              }
          

            });
          
          // Keep the exact same lossless PNG pixels, but avoid the synchronous
          // Base64 conversion and its ~33% temporary memory overhead.
          let annotPngBytes = null;
          let annotImage = null;
          try {
            annotPngBytes = await canvasToPngBytes(annotCanvas);
            annotImage = await pdfDoc.embedPng(annotPngBytes);
          } finally {
            // embedPng decodes pixels but does not yet embed/compress them.
            // Release the Canvas before compression, then finish this image
            // below so pdfDoc.images does not retain raw pixels for every page.
            annotCanvas.width = 0;
            annotCanvas.height = 0;
            annotPngBytes = null;
          }

          await annotImage.embed();

          // 将标注图像嵌入到PDF页面
          const pdfPage = pages[pageIndex];
          
          // 修复：确保Canvas图像尺寸与PDF页面尺寸匹配
          // Canvas实际尺寸是 viewport.width * canvasScale, viewport.height * canvasScale
          // PDF页面尺寸是 width, height
          // 需要确保图像正确缩放以匹配PDF页面


          pdfPage.drawImage(annotImage, {
            x: exportBox.x,
            y: exportBox.y,
            width: exportWidth,
            height: exportHeight,
            opacity: 1
          });
          annotImage = null;
          completedExportPages += 1;
          onProgress?.({ phase: 'rendering', completedPages: completedExportPages, totalPages: totalExportPages, pageNumber: pageNum });
          // Yield by elapsed main-thread time rather than absolute PDF page
          // number. This changes scheduling only; rendered pixels stay intact.
          if (performance.now() - lastMainThreadYieldAt >= 16) {
            await new Promise(resolve => setTimeout(resolve, 0));
            lastMainThreadYieldAt = performance.now();
          }
        }
      }
        const t1 = performance.now();
        console.log(`✅ 所有标注渲染完成，总耗时: ${(t1 - t0).toFixed(2)}ms`);
    }
    
    // Use one active attachment for every payload size, avoiding stale Keywords
    // and attachment copies becoming competing sources on the next open.
    if (saveMetadata) {
      onProgress?.({ phase: 'metadata' });
      const data = {annotations, timestamp: new Date().toISOString(), version: '1.0'};
      replacePdfAnnotationAttachment(pdfDoc, new TextEncoder().encode(JSON.stringify(data)), window.PDFLib);
      const keywords = String(pdfDoc.getKeywords() || '').replace(/ANNOTATION_DATA:[^\s]+/g, '').trim();
      pdfDoc.setKeywords([keywords, 'ANNOTATION_DATA:PDF标注查看器:1.0:ATTACHMENT'].filter(Boolean));
    }

    // 生成并返回PDF字节数据
    onProgress?.({ phase: 'serializing' });
    if (onProgress) await new Promise(resolve => setTimeout(resolve, 0));
    const { bytes: pdfBytes, blob: pdfBlob, diagnostics } = await savePdfWithTimeBudget(pdfDoc, {
      pdfLib: window.PDFLib,
      output: isElectron() ? output : 'blob',
      timeBudgetMs: includeImageAnnotations ? 16 : 12,
      chunkSizeBytes: includeImageAnnotations ? 8 * 1024 * 1024 : 4 * 1024 * 1024,
      onProgress: detail => onProgress?.({ phase: 'serializing', ...detail }),
    });
    const serializedPageCount = pdfDoc.getPageCount();
    const generatedOutput = appendPdfDraftIdentity(pdfBlob || pdfBytes,
      currentPdfDraftInfoRef.current, getAnnotationDraftUserKey(), serializedPageCount);
    const serializationLog = { ...diagnostics, pages: serializedPageCount, kind: includeImageAnnotations ? 'annotated' : 'editable' };
    window.__lastPdfSerializationTiming = serializationLog;
    console.info('[PDF封装耗时]', serializationLog);

    // Serialization has fully materialized the returned Uint8Array/Blob. Break
    // the large pdf-lib object graph now instead of waiting for a later V8 GC.
    // This does not alter the generated bytes or the download layout.
    let releasedIndirectObjects = 0;
    try {
      const indirectObjects = pdfDoc?.context?.indirectObjects;
      releasedIndirectObjects = Number(indirectObjects?.size || 0);
      if (Array.isArray(pages)) pages.length = 0;
      ['fonts', 'images', 'embeddedPages', 'embeddedFiles', 'javaScripts'].forEach(key => {
        if (Array.isArray(pdfDoc?.[key])) pdfDoc[key].length = 0;
      });
      indirectObjects?.clear?.();
    } catch (releaseError) {
      console.debug('[PDF导出内存释放] pdf-lib 对象释放延后:', releaseError?.message || releaseError);
    }
    pdfDoc = null;
    arrayBuffer = null;
    window.__lastPdfExportDocumentRelease = {
      releasedAt: new Date().toISOString(),
      kind: includeImageAnnotations ? 'annotated' : 'editable',
      pages: serializedPageCount,
      releasedIndirectObjects,
      blobAssemblyMode: diagnostics?.blobAssemblyMode || 'not-applicable'
    };
    // Give V8 one task boundary to reclaim the source copy and pdf-lib graph
    // before App starts the next export variant.
    await new Promise(resolve => setTimeout(resolve, 0));
    
    onProgress?.({ phase: 'generated' });
    if (!isElectron()) {
      const result = await optimizePdfExport(generatedOutput instanceof Blob ? generatedOutput : new Blob([generatedOutput], {type: 'application/pdf'}), {
        onStatus: status => publishPdfExportProgress({status})
      });
      if (result.warning) message.warning({content: `${result.warning}，将导出未经优化的完整 PDF`, duration: 6});
      else if (result.optimized) message.success(`PDF 无损优化完成，减少 ${(result.savedBytes / 1024 / 1024).toFixed(1)} MB`);
      return result.blob;
    }
    return generatedOutput;
  };
  return { generateAnnotatedPDFBytes };
}
