import { Modal, message } from 'antd';
// Submit annotations to H3yun and synchronize upload state.
export default function useTritiumUpload({
  annotations,
  setUploadStats,
  totalPages,
  tritiumUploadForm,
  pdfFileName,
  setTritiumUploadModalVisible,
  processAllMaterialNumbers,
  markAnnotationDraftDirty,
  setAnnotations,
  handleAutoSaveToOriginalFile,
}) {
  const handleUploadTritium = () => {
    // 过滤出未上传的标注（isUploaded 为 false 或 undefined 的标注，但前面已经处理了默认为true，所以主要是false）
    // 注意：如果是旧数据刚加载，会被置为true，所以这里主要针对新添加的
    const newAnnotations = annotations.filter(ann => ann.isUploaded === false);
    
    // 如果没有新增标注，但有历史标注，且用户非要上传（可能是重新上传），则使用全部标注？
    // 现在的需求是增量上传，所以如果没有新增标注，提示用户
    
    // 计算新增焊口所在的页数
    const newPages = new Set(newAnnotations.map(ann => ann.page));
    const newPageCount = newPages.size;
    const newWeldCount = newAnnotations.length;
    
    // 设置上传统计信息
    setUploadStats({
      weldCount: newWeldCount,
      pageCount: newPageCount
    });
    
    console.log(`📊 准备上传: 总标注 ${annotations.length} 个, 新增 ${newWeldCount} 个, 新增涉及 ${newPageCount} 页`);
    
    if (newWeldCount === 0 && annotations.length > 0) {
      // 询问用户是否强制上传所有数据（备用选项）
      Modal.confirm({
        title: '没有检测到新增标注',
        content: '所有标注似乎都已经上传过了。是否要强制重新上传所有标注？',
        okText: '强制上传所有',
        cancelText: '取消',
        onOk: () => {
           const totalStats = {
             weldCount: annotations.length,
             pageCount: totalPages || 0
           };
           setUploadStats(totalStats);
           
           // 强制上传模式：使用所有数据
           tritiumUploadForm.setFieldsValue({
            userName: '',
            projectName: pdfFileName || '',
            pageCount: totalStats.pageCount, // 强制上传时使用总页数
            weldCount: totalStats.weldCount, // 强制上传时使用总数量
            isForceUpload: true // 标记为强制上传
          });
          setTritiumUploadModalVisible(true);
        }
      });
      return;
    }
    
    if (annotations.length === 0) {
      message.warning('没有标注数据可上传');
      return;
    }
    
    // 重置表单并显示 Modal
    tritiumUploadForm.setFieldsValue({
      userName: '',
      projectName: pdfFileName || '',
      pageCount: newPageCount, // 使用新增标注涉及的页数
      weldCount: newWeldCount, // 使用新增标注的数量
      isForceUpload: false
    });
    setTritiumUploadModalVisible(true);
  };
  
  // 处理上传表单提交
  const handleTritiumUploadSubmit = async (values) => {
    const { userName, projectName, pageCount, personnelType, date, workHours, weldCount, isForceUpload } = values;
    
    // 🔧 通用氚云请求函数：支持 Electron 和 Web 环境
    const tritiumRequest = async (requestData) => {
      if (window.electronAPI && window.electronAPI.tritiumUpload) {
        // Electron 环境：使用 IPC
        return await window.electronAPI.tritiumUpload(requestData);
      } else {
        // Web 环境：使用 OCR 服务的代理 API
        console.log('🌐 [Web] 使用代理 API 请求氚云...');
        try {
          const proxyUrl = '/api/proxy/h3yun';
          const response = await fetch(proxyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestData)
          });
          
          if (!response.ok) {
            const errorText = await response.text();
            console.error('❌ 代理请求失败:', errorText);
            return { success: false, error: `代理请求失败 (${response.status}): ${errorText}` };
          }
          
          const result = await response.json();
          console.log('📨 代理响应:', result);
          return result;
        } catch (error) {
          console.error('❌ Web 代理请求异常:', error);
          return { success: false, error: `网络请求失败: ${error.message}` };
        }
      }
    };
    
    // 确定要上传的焊口数量
    // 如果是强制上传，或者表单中指定了数量，则使用表单值
    // 否则计算新增数量
    let targetWeldCount = weldCount;
    // 如果表单中未填写weldCount，使用默认值
    if (targetWeldCount === undefined || targetWeldCount === null) {
      if (isForceUpload) {
        targetWeldCount = annotations.length;
      } else {
        targetWeldCount = annotations.filter(ann => ann.isUploaded === false).length;
      }
    }
    
    const currentWeldCount = targetWeldCount; 
    
    // 处理可选字段的默认值
    const finalProjectName = projectName || '';
    const finalPageCount = pageCount !== undefined && pageCount !== null ? pageCount : 0;
    const finalPersonnelType = personnelType || '';
    
    try {
      message.loading({ content: '正在准备上传数据...', key: 'tritiumUpload' });
      
      // ==================================================================================
      // 💡 氚云人员ID映射配置 (针对人员单选控件)
      // 如果氚云中的"姓名"控件类型为[人员单选]，则必须传递人员ID (36位UUID)
      // 请在此处填入 姓名 -> 人员ID 的映射关系
      // ==================================================================================
      const USER_ID_MAP = {
        "纪婕": "592eb0aa-3840-4cee-ad59-5fe4b8816214",
        "张丽妹": "69ea8dd7-e3c5-4f4f-860c-5e73ae7ba3ac",
        "曹传章妈妈": "6eee8037-40d2-440b-a4c6-628fcbd8d77b",
        "陶炎": "7ef6e048-6868-442d-b495-d2aa193168c0",
        "沙雪平": "8d1b7663-10d1-4f91-a647-f9cccb1e3fd4",
        "凌秋月": "ac4cfca9-80ca-4499-b98f-27127563289f",
        "谷成浩": "b994b99c-16e6-467f-8579-806177709436",
        "王井会": "c36f9c28-895e-4f98-ab08-8fe8276dd7eb",
        "赵玲": "c4c2824b-300d-4700-a6bc-1ee608fbb110",
        "吴冠桦": "dbe65f22-5a9a-4510-a951-577ee6b0a59f",
        "殷玉善": "dcdf8bd9-e8c2-425c-a56d-d321a1e20fa2"
      };
      
      let submitUserName = userName;
      
      // 检查是否有对应的ID映射
      if (USER_ID_MAP[userName]) {
          submitUserName = USER_ID_MAP[userName];
          console.log(`👤 已将姓名 "${userName}" 转换为人员ID: ${submitUserName}`);
      } else {
          // 如果定义了映射但没找到匹配项，给出警告
          if (Object.keys(USER_ID_MAP).length > 0) {
              console.warn(`⚠️ 未找到姓名 "${userName}" 的ID映射，将直接使用姓名字符串提交。如果氚云控件是人员单选，这可能会失败。`);
          }
      }
      // ==================================================================================
      
      // 处理相邻行之间的材料编号重复
      const processedAnnotations = processAllMaterialNumbers(annotations);
      
      // 准备上传数据 - 转换为氚云格式的字符串数组
      // 数据工作日志表单：姓名在主表，项目名称和处理张数在子表
      
      // ⚠️ 调试：检查姓名字段是否有值
      console.log('📝 表单数据检查:', { 
        userName, 
        submitUserName, // 添加提交值的日志
        userNameType: typeof userName,
        userNameEmpty: !userName,
        personnelType: finalPersonnelType, 
        date 
      });

      // 如果姓名为空，给出警告
      if (!userName || userName.trim() === '') {
        message.warning('姓名字段为空，请填写姓名！');
        console.error('❌ 姓名字段为空，无法上传');
        return;
      }

      const bizObject = {
        F0000037: userName, // 姓名文本（主表字段）- 直接使用原始姓名文本
        F0000019: submitUserName, // 人员单选（主表字段）- 使用映射后的人员ID
        F0000029: finalPersonnelType, // 人员类型（主表字段）
        F0000020: date, // 时间（主表字段，格式：YYYY-MM-DD）
        // 子表数据：D148357F67d10547274c48d7bc977b28a4a9c6a6 是子表编码
        // 子表格式：直接是数组，不需要JSON.stringify
        D148357F67d10547274c48d7bc977b28a4a9c6a6: [
          {
            F0000025: finalProjectName,  // 子表字段：项目名称
            F0000030: finalPageCount,     // 子表字段：处理张数
            F0000026: workHours,     // 子表字段：工时
            F0000036: currentWeldCount, // 子表字段：焊口数量
            F0000035: '单线图落图' // 子表字段：数据来源（默认传入“单线图落图”）
          }
        ]
      };

      const bizObjectArray = [JSON.stringify(bizObject)];

      console.log('✅ 准备上传的工作日志数据:', bizObjectArray[0]);
      console.log('📊 上传信息详情:', { 
        userName, 
        projectName: finalProjectName, 
        pageCount: finalPageCount, 
        personnelType: finalPersonnelType, 
        date, 
        workHours, 
        weldCount: currentWeldCount,
        annotationCount: annotations.length 
      });
      
      // ⚠️ 特别检查F0000037字段（姓名字段正确编码）
      console.log('🔍 F0000037字段值:', bizObject.F0000037);

      // === 新增逻辑：查询当天是否存在该用户的记录 ===
      message.loading({ content: '正在检查当天记录...', key: 'tritiumUpload' });
      
      // 辅助函数：查询当天该用户的记录
      const queryExistingRecord = async (userValue, dateValue) => {
        // 构造Filter：仅按日期查询，前端再过滤用户
        // 理由：日期格式是标准的，而用户控件（F0000037）可能需要UserID，直接过滤可能不准确
        // 我们先拉取当天所有记录，然后在内存中匹配用户
        const filter = {
           "FromRowNum": 0,
           "RequireCount": true,
           "ReturnItems": [],
           "SortByCollection": [],
           "ToRowNum": 500,
           "Matcher": {
              "Type": "And", 
              "Matchers": [
                 {
                    "Type": "Item",
                    "Name": "F0000020",
                    "Operator": 2,
                    "Value": dateValue
                 }
              ]
           }
        };

        const result = await tritiumRequest({
            url: 'https://www.h3yun.com/OpenApi/Invoke',
            body: {
              ActionName: 'LoadBizObjects',
              SchemaCode: 'D148357st1mm2l5ga0ucn4ogzl05',
              Filter: JSON.stringify(filter),
              RequireCount: false
            }
          });
          
          // 如果查询成功，在前端进行用户过滤
          if (result.success && result.data && result.data.ReturnData && result.data.ReturnData.BizObjectArray) {
              const allRecords = result.data.ReturnData.BizObjectArray;
              console.log(`🔍 拉取到当天记录 ${allRecords.length} 条，正在前端筛选用户: ${userValue}...`);
              
              const targetRecords = allRecords.filter(record => {
                  // 尝试多种方式匹配用户
                  // 1. F0000037 字段（可能不存在或为空）
                  // 2. F0000019 字段（旧的姓名字段）
                  // 3. F0000019Object.ObjectId（人员单选的ObjectId）
                  
                  const recordUser37 = record.F0000037;
                  const recordUser19 = record.F0000019;
                  const recordUser19ObjectId = record.F0000019Object?.ObjectId;
                  
                  // 宽松匹配：userValue 可能是 GUID 或 姓名
                  let match = false;
                  
                  // 情况1: 直接匹配 F0000037
                  if (recordUser37 === userValue) match = true;
                  
                  // 情况2: 匹配 F0000019（姓名字段）
                  if (recordUser19 === userValue) match = true;
                  
                  // 情况3: 匹配 F0000019Object.ObjectId（GUID）
                  if (recordUser19ObjectId === userValue) match = true;
                  
                  // 情况4: 如果 userValue 是中文姓名，尝试模糊匹配
                  if (typeof recordUser19 === 'string' && recordUser19.includes(userValue)) match = true;
                  
                  if (match) {
                      console.log(`✅ 匹配成功: userValue=${userValue}, record.F0000019=${recordUser19}, record.F0000019Object.ObjectId=${recordUser19ObjectId}`);
                  }
                  
                  return match;
              });
              
              // 如果找到多条，返回第一条
              if (targetRecords.length > 0) {
                  console.log(`✅ 找到匹配记录:`, targetRecords[0]);
                  return {
                      success: true,
                      data: {
                          ReturnData: {
                              BizObjectArray: [targetRecords[0]]
                          }
                      }
                  };
              }
          }
          
          return { success: true, data: { ReturnData: { BizObjectArray: [] } } };
        };

        let existingRecord = null;
        try {
            const queryResult = await queryExistingRecord(submitUserName, date);
            if (queryResult.success && queryResult.data && queryResult.data.ReturnData && queryResult.data.ReturnData.BizObjectArray && queryResult.data.ReturnData.BizObjectArray.length > 0) {
                existingRecord = queryResult.data.ReturnData.BizObjectArray[0];
            }
        } catch (queryError) {
            console.warn('⚠️ 查询现有记录失败，将降级为直接创建新记录:', queryError);
        }

        // === 构造本次要上传的子表行数据 ===
        // 注意：这里需要与 bizObject 中的子表项保持一致
        const newSubtableItem = {
             F0000025: finalProjectName,  // 子表字段：项目名称
             F0000030: finalPageCount,     // 子表字段：处理张数
             F0000026: workHours,     // 子表字段：工时
             F0000036: currentWeldCount, // 子表字段：焊口数量
             F0000035: '单线图落图' // 子表字段：数据来源
        };
        const subtableCode = 'D148357F67d10547274c48d7bc977b28a4a9c6a6';

        let result;

        if (existingRecord) {
            // === 方案 B: 更新现有记录 (追加子表) ===
            message.loading({ content: '正在追加数据到现有记录...', key: 'tritiumUpload' });
            
            const bizObjectId = existingRecord.ObjectId || existingRecord.BizObjectId;
            console.log('📝 准备更新记录，BizObjectId:', bizObjectId, '现有记录:', existingRecord);
            
            // 获取现有子表数据
            let currentSubtableData = existingRecord[subtableCode] || [];
            if (!Array.isArray(currentSubtableData)) {
                currentSubtableData = [];
            }
            
            // 清洗现有数据，只保留必要的业务字段，避免携带系统字段导致更新问题
            const cleanSubtableData = currentSubtableData.map(item => ({
                F0000025: item.F0000025,
                F0000030: item.F0000030,
                F0000026: item.F0000026,
                F0000036: item.F0000036,
                F0000035: item.F0000035
            }));
            
            // 追加新数据
            const updatedSubtableData = [...cleanSubtableData, newSubtableItem];

            // 构造更新对象 - 只包含要更新的字段（子表）
            const updateBizObject = {
              [subtableCode]: updatedSubtableData
            };
            
            console.log('📤 准备调用UpdateBizObject，BizObjectId:', bizObjectId, 'updateBizObject:', JSON.stringify(updateBizObject, null, 2));

            // 调用 UpdateBizObject - BizObjectId 作为单独参数传递
            result = await tritiumRequest({
              url: 'https://www.h3yun.com/OpenApi/Invoke',
              body: {
                ActionName: 'UpdateBizObject',
                SchemaCode: 'D148357st1mm2l5ga0ucn4ogzl05',
                BizObjectId: bizObjectId,  // 单独传递 BizObjectId
                BizObject: JSON.stringify(updateBizObject),
                IsSubmit: true
              }
            });
            
        } else {
            // === 方案 A: 创建新记录 (原逻辑) ===
            message.loading({ content: '正在创建新的工作日志...', key: 'tritiumUpload' });
            
            // 调用氚云 API 上传（数据工作日志只需上传一条记录）
            result = await tritiumRequest({
              url: 'https://www.h3yun.com/OpenApi/Invoke',
              body: {
                ActionName: 'CreateBizObjects',
                SchemaCode: 'D148357st1mm2l5ga0ucn4ogzl05', // 数据工作日志表单编码
                BizObjectArray: bizObjectArray,
                IsSubmit: true
              }
            });
        }
        
        message.destroy('tritiumUpload');
        
        if (result.success) {
          const actionType = existingRecord ? '追加' : '上传';
          message.success(`成功${actionType}工作日志到氚云！\n姓名：${userName}\n项目：${projectName}\n处理张数：${pageCount}`);
          setTritiumUploadModalVisible(false);
          console.log(`✅ 工作日志${actionType}成功`);
          
          // 上传成功后，将所有未上传的标注标记为已上传
          // 如果是强制上传，则将所有标注标记为已上传
          markAnnotationDraftDirty();
          if (isForceUpload) {
             setAnnotations(prev => prev.map(ann => ({
               ...ann,
               isUploaded: true
             })));
             console.log('🔄 已将所有标注标记为"已上传"');
          } else {
             setAnnotations(prev => prev.map(ann => {
               // 只更新 isUploaded 为 false 的标注
               if (ann.isUploaded === false) {
                 return { ...ann, isUploaded: true };
               }
               return ann;
             }));
             console.log('🔄 已将新增标注标记为"已上传"');
          }
          
          // 触发保存到原文件，以持久化 isUploaded 状态
          // 注意：这会保存到PDF元数据中
          setTimeout(() => {
            handleAutoSaveToOriginalFile().catch(err => {
              console.warn('⚠️ 上传后自动保存状态失败:', err);
            });
          }, 1000);
          
        } else {
          message.error(`上传失败: ${result.error || '未知错误'}`);
          console.error('❌ 工作日志上传失败:', result.error);
        }
    } catch (error) {
      console.error('上传到氚云失败:', error);
      message.destroy('tritiumUpload');
      message.error(`上传失败: ${error.message}`);
    }
  };

  return {
    handleUploadTritium,
    handleTritiumUploadSubmit,
  };
}
