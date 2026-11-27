import { useCallback } from 'react';
import { ocrService } from '../../services/ocrService';
import { Modal } from 'antd';
import { buildOcrServerUrl } from '../../config/ocrServer';
// Diagnose OCR and MinerU service connectivity.
export default function useOcrDiagnosis() {
  const performMinerUServiceDiagnosis = useCallback(async () => {
    console.log('🔍 [MinerU诊断] 开始执行 MinerU 服务诊断...');

    const diagnosis = {
      success: false,
      issues: [],
      recommendations: []
    };

    const baseUrl = typeof ocrService.getMineruBaseUrl === 'function'
      ? await ocrService.getMineruBaseUrl()
      : 'http://192.168.32.61:8081';
    let port = '8081';
    try {
      port = new URL(baseUrl).port || '8081';
    } catch (error) {
      console.warn('[MinerU诊断] 无法解析 MinerU 地址端口，使用默认 8081:', error);
    }
    const healthUrl = `${baseUrl}/health`;

    try {
      console.log('🔍 [MinerU诊断] 检查地址:', healthUrl);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const response = await fetch(healthUrl, {
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        const healthData = await response.json();
        console.log('📊 [MinerU诊断] 健康检查响应:', healthData);

        if (healthData.ready) {
          console.log('✅ [MinerU诊断] MinerU 服务健康检查通过');
          diagnosis.success = true;
        } else {
          console.warn('⚠️ [MinerU诊断] MinerU 服务未就绪:', healthData.error);
          diagnosis.issues.push(`MinerU 服务未就绪: ${healthData.error || '未知原因'}`);
          diagnosis.recommendations.push('检查 WSL 中的 MinerU 服务是否正常启动');

          Modal.warning({
            title: '⚠️ MinerU 服务未完全就绪',
            content: (
              <div>
                <p><strong>状态:</strong> MinerU 服务已启动，但当前未就绪</p>
                <p><strong>原因:</strong> {healthData.error || '后台 worker 未正常运行'}</p>
                <p><strong>建议:</strong></p>
                <ul>
                  <li>检查 WSL 中的 MinerU 服务日志</li>
                  <li>确认 `mineru/app.py` 已在 8081 端口启动</li>
                  <li>如刚启动服务，请稍后重试</li>
                </ul>
                <p><strong>详细信息请查看控制台 (F12)</strong></p>
              </div>
            ),
            okText: '我知道了'
          });
        }
      } else {
        console.error('❌ [MinerU诊断] 健康检查失败:', response.status, response.statusText);
        diagnosis.issues.push(`MinerU 健康检查失败: HTTP ${response.status}`);
        diagnosis.recommendations.push('检查 WSL 中的 MinerU 服务是否正常运行');

        Modal.error({
          title: '❌ MinerU 服务健康检查失败',
          content: (
            <div>
              <p><strong>错误:</strong> HTTP {response.status} - {response.statusText}</p>
              <p><strong>可能原因:</strong></p>
              <ul>
                <li>MinerU 服务未正确启动</li>
                <li>WSL 端口 8081 未暴露或未监听</li>
                <li>服务内部报错</li>
              </ul>
              <p><strong>建议解决方案:</strong></p>
              <ul>
                <li>检查 WSL 中 `mineru/app.py` 是否正在运行</li>
                <li>确认 8081 端口可以从浏览器所在主机访问</li>
                <li>查看 WSL 侧服务日志获取详细错误信息</li>
              </ul>
            </div>
          ),
          okText: '我知道了'
        });
      }
    } catch (networkError) {
      if (networkError.name === 'AbortError') {
        console.error('❌ [MinerU诊断] 网络超时 (5秒)');
        diagnosis.issues.push('MinerU 服务连接超时');
        diagnosis.recommendations.push('检查 WSL 中的 MinerU 服务是否启动完成');
      } else {
        console.error('❌ [MinerU诊断] 网络连接失败:', networkError);
        diagnosis.issues.push(`MinerU 服务连接失败: ${networkError.message}`);
        diagnosis.recommendations.push('检查 WSL 中的 MinerU 服务进程和端口映射');
      }

      Modal.error({
        title: '🌐 MinerU 服务连接失败',
        content: (
          <div>
            <p><strong>无法连接到 MinerU 服务</strong></p>
            <p><strong>端口:</strong> {port}</p>
            <p><strong>可能原因:</strong></p>
            <ul>
              <li>WSL 中的 MinerU 服务未启动</li>
              <li>端口 {port} 未监听或未转发</li>
              <li>防火墙阻止浏览器访问该端口</li>
            </ul>
            <p><strong>解决方案:</strong></p>
            <ol>
              <li>确认 WSL 中已经启动 `mineru/app.py`</li>
              <li>检查 8081 端口监听情况</li>
              <li>确认当前页面的 hostname 能访问到该 MinerU 服务</li>
              <li>查看浏览器控制台和 WSL 服务日志</li>
            </ol>
          </div>
        ),
        okText: '我知道了'
      });
    }

    console.log('📋 [MinerU诊断] 诊断完成，总结如下:');
    console.log('  诊断结果:', diagnosis.success ? '✅ 通过' : '❌ 失败');
    if (diagnosis.issues.length > 0) {
      console.log('  发现的问题:', diagnosis.issues);
    }
    if (diagnosis.recommendations.length > 0) {
      console.log('  建议的解决方案:', diagnosis.recommendations);
    }

    return diagnosis;
  }, []);

  // OCR服务诊断函数
  const performOCRServiceDiagnosis = useCallback(async (engine = 'paddleocr') => {
    if (engine === 'mineru') {
      return await performMinerUServiceDiagnosis();
    }

    console.log('🔍 [OCR诊断] 开始执行OCR服务全面诊断...');
    
    const diagnosis = {
      success: false,
      issues: [],
      recommendations: []
    };

    try {
      // 步骤1: 检查OCR服务配置
      console.log('🔍 [OCR诊断] 步骤1: 检查OCR服务配置...');
      try {
        await ocrService.initialize();
        console.log('✅ [OCR诊断] OCR服务配置检查通过');
      } catch (configError) {
        console.error('❌ [OCR诊断] OCR服务配置检查失败:', configError);
        diagnosis.issues.push(`配置文件问题: ${configError.message}`);
        diagnosis.recommendations.push('检查app-config.json文件是否存在且格式正确');
        
        // 配置失败直接返回
        Modal.error({
          title: '🔧 OCR服务配置检查失败',
          content: (
            <div>
              <p><strong>问题:</strong> {configError.message}</p>
              <p><strong>解决方案:</strong></p>
              <ul>
                <li>检查 app-config.json 文件是否存在</li>
                <li>确认文件格式正确: {`{"ocr_server_port": 8765}`}</li>
                <li>重启应用重新加载配置</li>
              </ul>
              <p><strong>详细信息请查看控制台 (F12)</strong></p>
            </div>
          ),
          okText: '我知道了'
        });
        return diagnosis;
      }

      // 步骤2: 检查网络连通性
      console.log('🔍 [OCR诊断] 步骤2: 检查网络连通性...');
      const port = ocrService.port || 8765;
      const healthUrl = typeof ocrService.getOcrUrl === 'function'
        ? ocrService.getOcrUrl('/health')
        : `${buildOcrServerUrl()}/health`;
      console.log('🔍 [OCR诊断] 检查地址:', healthUrl);
      
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        
        const response = await fetch(healthUrl, {
          signal: controller.signal,
          headers: { 'Accept': 'application/json' }
        });
        
        clearTimeout(timeoutId);
        
        if (response.ok) {
          const healthData = await response.json();
          console.log('📊 [OCR诊断] 健康检查响应:', healthData);
          
          if (healthData.ready) {
            console.log('✅ [OCR诊断] OCR服务健康检查通过');
            diagnosis.success = true;
          } else {
            console.warn('⚠️ [OCR诊断] OCR服务未就绪:', healthData.error);
            diagnosis.issues.push(`OCR引擎未就绪: ${healthData.error || '未知原因'}`);
            diagnosis.recommendations.push('等待OCR引擎初始化完成，或重启应用');
            
            Modal.warning({
              title: '⚠️ OCR服务未完全就绪',
              content: (
                <div>
                  <p><strong>状态:</strong> OCR服务已启动，但引擎未就绪</p>
                  <p><strong>原因:</strong> {healthData.error || '引擎正在初始化中'}</p>
                  <p><strong>建议:</strong></p>
                  <ul>
                    <li>等待1-2分钟让OCR引擎完成初始化</li>
                    <li>检查模型文件是否完整</li>
                    <li>如果问题持续，请重启应用</li>
                  </ul>
                  <p><strong>详细信息请查看控制台 (F12)</strong></p>
                </div>
              ),
              okText: '我知道了'
            });
          }
        } else {
          console.error('❌ [OCR诊断] 健康检查失败:', response.status, response.statusText);
          diagnosis.issues.push(`健康检查失败: HTTP ${response.status}`);
          diagnosis.recommendations.push('检查OCR服务是否正常运行');
          
          Modal.error({
            title: '❌ OCR服务健康检查失败',
            content: (
              <div>
                <p><strong>错误:</strong> HTTP {response.status} - {response.statusText}</p>
                <p><strong>可能原因:</strong></p>
                <ul>
                  <li>OCR服务内部错误</li>
                  <li>服务正在启动中</li>
                  <li>端口被其他程序占用</li>
                </ul>
                <p><strong>建议解决方案:</strong></p>
                <ul>
                  <li>重启应用</li>
                  <li>检查端口 {port} 是否被占用</li>
                  <li>查看控制台获取详细错误信息</li>
                </ul>
              </div>
            ),
            okText: '我知道了'
          });
        }
      } catch (networkError) {
        if (networkError.name === 'AbortError') {
          console.error('❌ [OCR诊断] 网络超时 (5秒)');
          diagnosis.issues.push('网络连接超时');
          diagnosis.recommendations.push('检查OCR服务是否启动');
        } else {
          console.error('❌ [OCR诊断] 网络连接失败:', networkError);
          diagnosis.issues.push(`网络连接失败: ${networkError.message}`);
          diagnosis.recommendations.push('检查OCR服务进程是否运行');
        }
        
        // 进一步检查端口占用
        console.log('🔍 [OCR诊断] 步骤3: 检查端口占用情况...');
        Modal.error({
          title: '🌐 OCR服务连接失败',
          content: (
            <div>
              <p><strong>无法连接到OCR服务</strong></p>
              <p><strong>端口:</strong> {port}</p>
              <p><strong>可能原因:</strong></p>
              <ul>
                <li>OCR服务未启动 (最常见)</li>
                <li>端口 {port} 被其他程序占用</li>
                <li>防火墙阻止连接</li>
                <li>OCR服务启动失败</li>
              </ul>
              <p><strong>解决方案:</strong></p>
              <ol>
                <li><strong>重启应用</strong> (推荐首选)</li>
                <li>检查端口占用: <code>netstat -ano | findstr :{port}</code></li>
                <li>更换端口: 使用 <code>change_ocr_port.js</code> 脚本</li>
                <li>查看控制台 (F12) 获取详细错误信息</li>
              </ol>
            </div>
          ),
          okText: '我知道了'
        });
      }

    } catch (error) {
      console.error('❌ [OCR诊断] 诊断过程出错:', error);
      diagnosis.issues.push(`诊断过程错误: ${error.message}`);
      diagnosis.recommendations.push('重启应用并重试');
      
      Modal.error({
        title: '⚠️ OCR服务诊断失败',
        content: (
          <div>
            <p><strong>诊断过程中发生错误:</strong> {error.message}</p>
            <p><strong>建议:</strong> 重启应用并重试</p>
          </div>
        ),
        okText: '我知道了'
      });
    }

    // 输出诊断总结
    console.log('📋 [OCR诊断] 诊断完成，总结如下:');
    console.log('  诊断结果:', diagnosis.success ? '✅ 通过' : '❌ 失败');
    if (diagnosis.issues.length > 0) {
      console.log('  发现的问题:', diagnosis.issues);
    }
    if (diagnosis.recommendations.length > 0) {
      console.log('  建议的解决方案:', diagnosis.recommendations);
    }

    return diagnosis;
  }, [performMinerUServiceDiagnosis]);

  return {
    performOCRServiceDiagnosis,
  };
}
