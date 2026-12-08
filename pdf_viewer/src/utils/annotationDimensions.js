// Display and PDF export resolve page/frame units at their own boundaries.
// Only the shape sizing rules are shared here; no document state is retained.
export function calculateAnnotationDimensions(text, fontSize = 34, {
  baseFrameSize = 56.7,
  fixedA3Shape = false
} = {}) {
  text = String(text || '');
  let textWidth = 0;
  for (let i = 0; i < text.length; i++) {
    textWidth += /[\u4e00-\u9fa5]/.test(text[i]) ? fontSize : fontSize * 0.6;
  }

  // Preserve the existing short-text expansion rule; fixed A3 shapes never expand.
  const textBasedDiagonalLength = Math.max(textWidth + 12, fontSize + 12);
  const diagonalLength = !fixedA3Shape && text.length < 2 && textBasedDiagonalLength > baseFrameSize
    ? textBasedDiagonalLength
    : baseFrameSize;
  const frameScale = Math.max(0.35, baseFrameSize / 56.7);

  return {
    circleRadius: diagonalLength / 2,
    diamondRadius: diagonalLength / 2,
    rectangleHalfSide: diagonalLength / (2 * Math.sqrt(2)),
    textRectangleWidth: Math.max(
      textWidth + 2,
      (textWidth + Math.max(2, fontSize * 0.18)) * frameScale
    ),
    textRectangleHeight: Math.max(fontSize * 1.02, fontSize * 1.1 * frameScale),
    lineLength: diagonalLength,
    diagonalLength
  };
}
