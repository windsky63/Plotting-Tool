const ANNOTATION_POSITION_FIELDS = new Set(['startX', 'startY', 'endX', 'endY', 'hasLeaderLine']);
const ANNOTATION_CONTENT_FIELDS = new Set([
  'text', 'topText', 'jointTypeText', 'materialNumber', 'materialBinding', 'materialBindings',
  'materialBindingPage', 'borderShape', 'attributes', 'pipelineNumber', 'pipeClass', 'remark'
]);

export const getAnnotationOrigin = annotation => (
  annotation?.origin === 'auto' || annotation?.origin === 'manual'
    ? annotation.origin
    : (annotation?.isBatchGenerated ? 'auto' : 'manual')
);
export const classifyAnnotationEdit = fields => {
  const keys = Array.from(new Set(fields || []));
  const hasPosition = keys.some(key => ANNOTATION_POSITION_FIELDS.has(key));
  const hasContent = keys.some(key => ANNOTATION_CONTENT_FIELDS.has(key));
  const hasStyle = keys.some(key => !ANNOTATION_POSITION_FIELDS.has(key) && !ANNOTATION_CONTENT_FIELDS.has(key));
  if (hasPosition && !hasContent && !hasStyle) return 'layout';
  if ([hasPosition, hasContent, hasStyle].filter(Boolean).length > 1) return 'mixed';
  if (hasContent) return 'content';
  return 'style';
};
export const buildOriginCounts = annotations => (annotations || []).reduce((counts, annotation) => {
  const origin = getAnnotationOrigin(annotation);
  counts[origin] = (counts[origin] || 0) + 1;
  return counts;
}, {});
export const buildPrimitiveChanges = (before, after, fields) => Object.fromEntries(
  (fields || []).filter(field => {
    const oldValue = before?.[field];
    const newValue = after?.[field];
    return ['string', 'number', 'boolean'].includes(typeof oldValue)
      || ['string', 'number', 'boolean'].includes(typeof newValue)
      || oldValue === null
      || newValue === null;
  }).map(field => [field, { from: before?.[field] ?? '', to: after?.[field] ?? '' }])
);

export const buildLayoutQualitySnapshot = (annotations = [], weldStats = {}) => {
  const autoAnnotations = annotations.filter(annotation => (
    annotation?.type === 'text' &&
    annotation?.isBatchGenerated &&
    getAnnotationOrigin(annotation) === 'auto'
  ));
  const correctedAutoAnnotations = autoAnnotations.filter(annotation => annotation.qualityModified === true);
  const manualCorrectionAnnotations = annotations.filter(annotation => (
    annotation?.type === 'text' &&
    getAnnotationOrigin(annotation) === 'manual' &&
    (annotation.qualityCorrection === true || !!annotation.batchRunId)
  ));
  const deletedAutoCount = Math.max(0, Number(weldStats?.deleted || 0));
  const initialAutoCount = autoAnnotations.length + deletedAutoCount;
  const finalWeldCount = autoAnnotations.length + manualCorrectionAnnotations.length;
  const acceptedAutoCount = Math.max(0, autoAnnotations.length - correctedAutoAnnotations.length);
  return {
    initialAutoCount,
    currentAutoCount: autoAnnotations.length,
    acceptedAutoCount,
    correctedAutoCount: correctedAutoAnnotations.length,
    deletedAutoCount,
    manualCorrectionCount: manualCorrectionAnnotations.length,
    finalWeldCount,
    onePassAccuracy: finalWeldCount > 0 ? acceptedAutoCount / finalWeldCount : null,
    correctionRate: initialAutoCount > 0 ? correctedAutoAnnotations.length / initialAutoCount : null,
    deletionRate: initialAutoCount > 0 ? deletedAutoCount / initialAutoCount : null,
    missedAdditionRate: finalWeldCount > 0 ? manualCorrectionAnnotations.length / finalWeldCount : null
  };
};

