import { normalizeTextRectangleAnnotation, DEFAULT_TEXT_RECTANGLE_FRAME_SIZE } from './textRectangleFrame';

export function createManualAnnotation(annotation, { color, frameSize, latestBatchAnnotation } = {}) {
  const batchRunId = annotation.batchRunId || latestBatchAnnotation?.batchRunId || null;
  return normalizeTextRectangleAnnotation({
    ...annotation,
    id: annotation.id || `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    timestamp: annotation.timestamp || new Date().toISOString(),
    type: 'text',
    color,
    frameSize: annotation.borderShape === 'text-rectangle'
      ? DEFAULT_TEXT_RECTANGLE_FRAME_SIZE
      : (annotation.frameSize ?? (frameSize || 56.7)),
    isUploaded: false,
    origin: 'manual',
    batchRunId,
    qualityCorrection: !!batchRunId,
    qualityModified: false,
    isBatchGenerated: false
  });
}
