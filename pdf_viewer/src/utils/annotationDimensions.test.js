import { calculateAnnotationDimensions } from './annotationDimensions';
import { getFixedA3TenMmFrameSize } from './pageAnnotationScale';

test('ordinary labels retain the configured frame size and shape proportions', () => {
  const sizes = calculateAnnotationDimensions('W18', 34);
  expect(sizes.diagonalLength).toBe(56.7);
  expect(sizes.circleRadius).toBe(28.35);
  expect(sizes.diamondRadius).toBe(28.35);
  expect(sizes.rectangleHalfSide).toBe(56.7 / (2 * Math.sqrt(2)));
  expect(sizes.lineLength).toBe(56.7);
});

test('only short labels expand and fixed A3 frames never expand', () => {
  expect(calculateAnnotationDimensions('中', 80).diagonalLength).toBe(92);
  expect(calculateAnnotationDimensions('中文', 80).diagonalLength).toBe(56.7);
  expect(calculateAnnotationDimensions('中', 80, { fixedA3Shape: true }).diagonalLength).toBe(56.7);
});

test('text rectangles keep mixed Chinese/Latin width and minimum height', () => {
  const sizes = calculateAnnotationDimensions('中A', 20);
  expect(sizes.textRectangleWidth).toBeCloseTo(35.6);
  expect(sizes.textRectangleHeight).toBe(22);
  const smallFrame = calculateAnnotationDimensions('中A', 20, { baseFrameSize: 5 });
  expect(smallFrame.textRectangleWidth).toBe(34);
  expect(smallFrame.textRectangleHeight).toBe(20.4);
});

test('empty and numeric label inputs retain the original coercion rules', () => {
  expect(calculateAnnotationDimensions(null)).toEqual(calculateAnnotationDimensions(''));
  expect(calculateAnnotationDimensions(123)).toEqual(calculateAnnotationDimensions('123'));
  expect(calculateAnnotationDimensions(0)).toEqual(calculateAnnotationDimensions(''));
});

test('page-specific A3 frame sizes remain independent of the active page', () => {
  const a3 = getFixedA3TenMmFrameSize({ width: 1190.55, height: 841.89 });
  const a1 = getFixedA3TenMmFrameSize({ width: 2381.1, height: 1683.78 });
  const a3Sizes = calculateAnnotationDimensions('W18', 34, { baseFrameSize: a3, fixedA3Shape: true });
  const a1Sizes = calculateAnnotationDimensions('W18', 34, { baseFrameSize: a1, fixedA3Shape: true });
  expect(a1Sizes.diagonalLength).toBeCloseTo(a3Sizes.diagonalLength * 2);
});
