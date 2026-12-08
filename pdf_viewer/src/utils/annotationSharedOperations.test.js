import { calculateAnnotationConnectionPoint as connect } from './annotationConnectionPoint';
import { createManualAnnotation } from './createManualAnnotation';
import { draftTime } from './draftRecovery';

const annotation = { startX: 0, startY: 100, endX: 100, endY: 100, hasLeaderLine: true };

test('leader endpoints respect rotated rectangles, aliases and degenerate lines', () => {
  expect(connect(annotation, 'circle', 20)).toEqual({ connectionX: 80, connectionY: 100 });
  expect(connect(annotation, 'shop-weld', 20)).toEqual(connect(annotation, 'circle', 20));
  expect(connect(annotation, 'field-weld', 20)).toEqual(connect(annotation, 'diamond', 20));
  const rotated = connect({ ...annotation, rotation: 90 }, 'pipe-tag', { width: 130, height: 23 });
  expect(rotated.connectionX).toBeCloseTo(88.5);
  expect(rotated.connectionY).toBeCloseTo(100);
  expect(connect(annotation, 'pipe-tag')).toEqual({ connectionX: 35, connectionY: 100 });
  expect(connect({ ...annotation, startX: 100 }, 'circle', 20)).toEqual({ connectionX: 100, connectionY: 100 });
  expect(connect({ ...annotation, hasLeaderLine: false }, 'circle', 20)).toBeNull();
});

test('manual creation preserves caller identity and rule data, resets old upload state', () => {
  const input = { id: 'existing', timestamp: '2026-01-01', text: 'R18', ruleId: 'rule',
    frameSize: 80, isUploaded: true, isBatchGenerated: true, batchRunId: 'original' };
  const result = createManualAnnotation(input, { color: '#f00', frameSize: 100,
    latestBatchAnnotation: { batchRunId: 'latest' } });
  expect(result).toMatchObject({ id: 'existing', timestamp: '2026-01-01', text: 'R18',
    ruleId: 'rule', frameSize: 80, color: '#f00', batchRunId: 'original',
    origin: 'manual', type: 'text', isUploaded: false, isBatchGenerated: false,
    qualityCorrection: true, qualityModified: false });
  expect(input.isUploaded).toBe(true);
  const rectangle = createManualAnnotation({ borderShape: 'text-rectangle', frameSize: 120 },
    { latestBatchAnnotation: { batchRunId: 'latest' } });
  expect(rectangle.frameSize).toBe(56.7);
  expect(rectangle.batchRunId).toBe('latest');
  expect(rectangle.id).toBeTruthy();
  expect(Number.isFinite(Date.parse(rectangle.timestamp))).toBe(true);
});

test('draft time supports historical timestamp fields, numeric dates and field priority', () => {
  const time = Date.parse('2026-01-01T12:00:00Z');
  expect(draftTime({ timestamp: '2026-01-01T12:00:00Z' })).toBe(time);
  expect(draftTime({ updatedAt: time })).toBe(time);
  expect(draftTime({ savedAt: '2026-01-01T12:00:00Z', timestamp: '2025-01-01' })).toBe(time);
  expect(draftTime({ updatedAt: 'invalid' })).toBe(0);
  expect(draftTime(null)).toBe(0);
});
