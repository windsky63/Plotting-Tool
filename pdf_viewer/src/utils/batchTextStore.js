import { PageDataCache } from './pageDataCache';
import { estimateVectorBytes } from './pageVectorStore';

export const summarizeBatchText = data => {
  if (!data) return null;
  const { detections, rawTexts, rawContent, ...metadata } = data;
  return { ...metadata, detectionCount: detections?.length ?? data.detectionCount ?? 0,
    hasFullText: data.hasFullText || Array.isArray(detections), _isLightData: true };
};

// Only the service owns full results. React panels receive metadata, never a
// second reference to every page's coordinates. Failed writes remain resident.
export class BatchTextStore extends PageDataCache {
  constructor(storage, { maxPages = 3, maxBytes = 16 * 1024 * 1024 } = {}) {
    super(0, storage);
    this.maxPages = maxPages;
    this.maxBytes = maxBytes;
  }

  _extractLightData(data) { return summarizeBatchText(data); }

  _performCleanup() {
    const pages = Object.keys(this.dataStore);
    let bytes = pages.reduce((sum, page) => sum + estimateVectorBytes(this.dataStore[page]), 0);
    let count = pages.length;
    for (const page of pages) {
      if (count <= this.maxPages && bytes <= this.maxBytes) break;
      if (!this.persisted.has(page) || this.persisted.get(page) !== this.revisions.get(page)) continue;
      bytes -= estimateVectorBytes(this.dataStore[page]);
      delete this.dataStore[page];
      count--;
    }
  }
}
