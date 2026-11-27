/**
 * 页面数据缓存管理工具
 * 用于大批量识别时的内存优化，只保留当前页前后N页的数据
 */

import { recognitionDiskStore } from './recognitionDiskStore';

let nextSession = 0;

export class PageDataCache {
  constructor(cacheSize = 20, storage = recognitionDiskStore) {
    this.storage = storage;
    this.scope = `${Date.now()}:${++nextSession}:${Math.random()}`;
    this.revisions = new Map();
    this.persisted = new Map();
    this.pendingWrites = new Map();
    this.pendingReads = new Map();
    this.listeners = new Set();
    // 缓存窗口大小（当前页前后各保留N页）
    this.cacheSize = cacheSize;
    
    // 数据存储
    this.dataStore = {}; // {pageNum: data}
    this.statusStore = {}; // {pageNum: status}
    this.lightDataStore = {}; // {pageNum: lightData} - 轻量级数据存储（只保留关键信息）
    
    // 统计信息
    this.totalPages = 0;
    this.recognizedCount = 0;
    
    // 清理计数器
    this.cleanupCounter = 0;
    this.cleanupInterval = 10; // 每识别10页触发一次清理
    
    // 批量识别模式标志
    this.isBatchMode = false;
    this.batchModeStartPage = null;
    // Background recognition must never change the identity of the visible page.
    // Before a viewer selects a page, cleanup follows recognition progress.
    this.visiblePage = null;
    this.lastRecognizedPage = 1;
  }

  /**
   * 提取轻量级数据（保留完整材料/支架数据用于导出，清理大量的detections坐标）
   * 详细坐标保存在磁盘缓存中，回到该页时恢复；导出摘要继续常驻内存。
   */
  _extractLightData(data) {
    if (!data) return null;
    
    return {
      drawingNumber: data.drawingNumber || '',
      pipelineNumber: data.pipelineNumber || '',
      pageNumber: data.pageNumber || '',
      isScaffoldMode: data.isScaffoldMode || false,
      isMaterialMode: data.isMaterialMode || false,
      pageInfo: data.pageInfo || {},
      // 🔑 保留完整的材料和支架数据（用于导出Excel）
      materials: data.materials || [],
      scaffolds: data.scaffolds || data.scaffoldData || [],
      scaffoldData: data.scaffoldData || data.scaffolds || [],
      // 详细坐标不放入常驻摘要，回页时从磁盘恢复。
      // detections: 不保留
    };
  }

  /**
   * 设置页面数据
   */
  setPageData(pageNum, data) {
    pageNum = String(pageNum);
    const revision = (this.revisions.get(pageNum) || 0) + 1;
    this.revisions.set(pageNum, revision);
    this.persisted.delete(pageNum);
    const scope = this.scope;
    if (!data) {
      delete this.lightDataStore[pageNum];
    } else {
      // Versioned keys prevent a slow older write from overwriting a newer result.
      const write = Promise.resolve().then(() => this.storage.write(`${scope}:${pageNum}:${revision}`, data))
        .then(() => {
          if (this.scope === scope && this.revisions.get(pageNum) === revision) {
            this.persisted.set(pageNum, revision);
            this._performCleanup(this.lastRecognizedPage);
          }
        }).catch(error => {
          if (this.scope === scope && this.revisions.get(pageNum) === revision) {
            this.lastDiskError = error?.message || String(error);
          }
        }).finally(() => {
          if (this.pendingWrites.get(pageNum) === write) this.pendingWrites.delete(pageNum);
        });
      this.pendingWrites.set(pageNum, write);
    }
    this.lastRecognizedPage = Number(pageNum) || this.lastRecognizedPage;
    // 保存完整数据
    this.dataStore[pageNum] = data;
    
    // 同时保存轻量级数据（用于长期访问）
    if (data) {
      this.lightDataStore[pageNum] = this._extractLightData(data);
    }
    
    // 定期触发清理
    this.cleanupCounter++;
    if (this.cleanupCounter >= this.cleanupInterval) {
      this.cleanupCounter = 0;
      // 延迟清理，避免阻塞当前操作
      setTimeout(() => {
        if (this.scope === scope) this._performCleanup(this.lastRecognizedPage);
      }, 100);
    }
  }

  /**
   * 设置页面状态
   */
  setPageStatus(pageNum, status) {
    this.statusStore[pageNum] = status;
    
    if (status === 'completed') {
      this.recognizedCount++;
    }
  }

  /**
   * 获取页面数据
   */
  getPageData(pageNum) {
    // 优先返回完整数据
    if (this.dataStore[pageNum]) {
      return this.dataStore[pageNum];
    }
    
    // 如果完整数据已被清理，返回轻量级数据（至少能显示基本信息）
    if (this.lightDataStore[pageNum]) {
      console.log(`📋 第${pageNum}页: 返回轻量级数据（完整数据已清理）`);
      return {
        ...this.lightDataStore[pageNum],
        _isLightData: true // 标记这是轻量级数据
      };
    }
    
    return null;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Task reads never change the visible page or repopulate its display cache.
  async readFullPage(pageNum, { scope = this.scope } = {}) {
    pageNum = String(pageNum);
    const revision = this.revisions.get(pageNum);
    const check = () => {
      if (scope !== this.scope || revision !== this.revisions.get(pageNum)) {
        throw new Error(`第 ${pageNum} 页读取期间文档或识别结果已改变，请重试`);
      }
    };
    check();
    if (this.dataStore[pageNum]) return this.dataStore[pageNum];
    if (!revision) return null;
    await this.pendingWrites.get(pageNum);
    check();
    if (this.dataStore[pageNum]) return this.dataStore[pageNum];
    if (!this.lightDataStore[pageNum]) return null;
    if (this.persisted.get(pageNum) !== revision) {
      throw new Error(`第 ${pageNum} 页完整识别结果尚未保存`);
    }
    const data = await this.storage.read(`${scope}:${pageNum}:${revision}`);
    check();
    if (!data) throw new Error(`第 ${pageNum} 页识别缓存缺失，请重新识别该页`);
    return data;
  }

  async restorePage(pageNum) {
    pageNum = String(pageNum);
    if (this.dataStore[pageNum]) return this.dataStore[pageNum];
    if (this.pendingReads.has(pageNum)) return this.pendingReads.get(pageNum);
    const scope = this.scope;
    const revision = this.revisions.get(pageNum);
    if (!revision || this.persisted.get(pageNum) !== revision) return null;
    const read = Promise.resolve().then(() => this.storage.read(`${scope}:${pageNum}:${revision}`))
      .then(data => {
        if (this.scope !== scope || this.revisions.get(pageNum) !== revision) return null;
        if (!data) throw new Error(`第 ${pageNum} 页识别缓存缺失`);
        // A late read after navigation must not repopulate distant pages.
        if (this.visiblePage !== Number(pageNum)) return null;
        this.dataStore[pageNum] = data;
        this.listeners.forEach(listener => listener());
        return data;
      }).finally(() => {
        if (this.pendingReads.get(pageNum) === read) this.pendingReads.delete(pageNum);
      });
    this.pendingReads.set(pageNum, read);
    return read;
  }

  async showPage(pageNum) {
    this.visiblePage = Math.max(1, Number(pageNum) || 1);
    return this.restorePage(this.visiblePage);
  }

  /**
   * 获取页面状态
   */
  getPageStatus(pageNum) {
    return this.statusStore[pageNum] || 'unrecognized';
  }

  /**
   * 获取页面数据和状态
   */
  getPage(pageNum) {
    return {
      data: this.getPageData(pageNum),
      status: this.getPageStatus(pageNum)
    };
  }

  /**
   * 检查页面是否在缓存中
   */
  hasPage(pageNum) {
    return this.dataStore.hasOwnProperty(pageNum);
  }

  /**
   * 启用批量识别模式（更激进的内存管理）
   */
  enableBatchMode(startPage) {
    this.isBatchMode = true;
    this.batchModeStartPage = startPage;
    console.log('🚀 启用批量识别模式: 激进内存管理已启动');
  }

  /**
   * 禁用批量识别模式
   */
  disableBatchMode() {
    this.isBatchMode = false;
    this.batchModeStartPage = null;
    console.log('⏸️ 批量识别模式已关闭');
  }

  /**
   * 执行内存清理（保留当前页前后N页的完整数据）
   */
  _performCleanup(currentPage, forcedCacheSize = null) {
    // All cleanup paths (including delayed jobs and emergency cleanup) protect
    // the user's current page rather than the page most recently recognized.
    currentPage = Math.max(1, Number(this.visiblePage ?? currentPage) || 1);
    // 批量识别模式：增大缓存窗口到30页（从5页提升）
    // 保证用户翻页时仍能看到附近页面的完整数据
    const effectiveCacheSize = Number.isFinite(forcedCacheSize)
      ? Math.max(0, Number(forcedCacheSize))
      : (this.isBatchMode ? 30 : this.cacheSize);
    
    const minPage = Math.max(1, currentPage - effectiveCacheSize);
    const maxPage = currentPage + effectiveCacheSize;
    
    const pagesToRemove = [];
    
    // 找出需要清理完整数据的页面
    for (const pageNum in this.dataStore) {
      const page = parseInt(pageNum);
      if ((page < minPage || page > maxPage) &&
          this.persisted.get(pageNum) === this.revisions.get(pageNum) &&
          this.persisted.has(pageNum)) {
        pagesToRemove.push(pageNum);
      }
    }
    
    if (pagesToRemove.length > 0) {
      const mode = this.isBatchMode ? '[批量模式]' : '';
      console.log(`🧹 ${mode} 清理完整数据: 移除 ${pagesToRemove.length} 页 (保留范围: ${minPage}-${maxPage})`);
      
      // 只移除完整数据，保留轻量级数据和状态
      pagesToRemove.forEach(pageNum => {
        delete this.dataStore[pageNum];
        // 保留 lightDataStore 和 statusStore（占用内存很小）
      });
      
      // 输出统计信息
      if (process.env.NODE_ENV === 'development') {
        console.log(`📊 缓存统计: 完整数据${Object.keys(this.dataStore).length}页, 轻量数据${Object.keys(this.lightDataStore).length}页`);
      }
    }
  }

  /**
   * 手动触发清理
   */
  cleanup(currentPage) {
    this._performCleanup(currentPage);
  }

  /**
   * 内存达到临界值时立即缩小完整数据窗口。
   * 此路径有意忽略批量模式的 30 页窗口；轻量数据和识别状态仍保留。
   */
  emergencyCleanup(currentPage = this.visiblePage ?? this.lastRecognizedPage) {
    const page = Math.max(1, Number(currentPage) || 1);
    this._performCleanup(page, 2);
    return this.getStats();
  }

  /**
   * 获取所有已识别的页码列表（用于导出）
   */
  getRecognizedPages() {
    return Object.keys(this.statusStore)
      .filter(pageNum => this.statusStore[pageNum] === 'completed')
      .map(pageNum => parseInt(pageNum))
      .sort((a, b) => a - b);
  }

  /**
   * 获取所有已识别页面的数据（用于导出）
   * 注意：如果数据已被清理，返回的数据中会缺失
   */
  getAllRecognizedData() {
    const result = {};
    this.getRecognizedPages().forEach(pageNum => {
      if (this.hasPage(pageNum)) {
        result[pageNum] = {
          data: this.getPageData(pageNum),
          status: this.getPageStatus(pageNum)
        };
      }
    });
    return result;
  }

  /**
   * 获取统计信息
   */
  getStats() {
    return {
      totalRecognized: this.recognizedCount,
      cachedPages: Object.keys(this.dataStore).length,
      lightPages: Object.keys(this.lightDataStore).length,
      totalTrackedPages: Object.keys(this.statusStore).length,
      cacheSize: this.cacheSize
    };
  }

  /**
   * 重置缓存
   */
  reset() {
    this.scope = `${Date.now()}:${++nextSession}:${Math.random()}`;
    this.revisions.clear();
    this.persisted.clear();
    this.pendingWrites.clear();
    this.pendingReads.clear();
    this.storage.prune?.().catch(() => {});
    this.dataStore = {};
    this.statusStore = {};
    this.lightDataStore = {};
    this.recognizedCount = 0;
    this.cleanupCounter = 0;
    this.visiblePage = null;
    this.lastRecognizedPage = 1;
    console.log('🔄 页面数据缓存已重置');
  }

  /**
   * 调整缓存大小
   */
  setCacheSize(size) {
    this.cacheSize = Math.max(3, size); // 常规模式最小保留前后各3页
    console.log(`⚙️ 缓存大小已调整为: 前后各${this.cacheSize}页`);
  }
}

// 创建单例
const pageDataCache = new PageDataCache(20); // 默认保留前后20页

export default pageDataCache;
