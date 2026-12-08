// Keep the original annotation resolution, but do not make PDF readers decode
// full-page RGB/alpha images when only a small area contains marks.
export function cropPdfAnnotationCanvas(source, exportBox) {
  const width = source.width;
  const height = source.height;
  const context = source.getContext('2d');
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  // Bound temporary readback memory instead of copying the entire RGBA canvas.
  const rowsPerStrip = Math.max(1, Math.floor(1024 * 1024 / (width * 4)));
  for (let y = 0; y < height; y += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, height - y);
    const { data } = context.getImageData(0, y, width, rows);
    for (let row = 0; row < rows; row += 1) {
      const offset = row * width * 4;
      for (let x = 0; x < width; x += 1) {
        // Include even alpha=1: faint antialiased edges and thin leaders matter.
        if (data[offset + x * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y + row);
        bottom = Math.max(bottom, y + row);
      }
    }
  }
  if (right < left) return null;

  // Retain a small transparent border for interpolation at the image boundary.
  left = Math.max(0, left - 2);
  top = Math.max(0, top - 2);
  right = Math.min(width, right + 3);
  bottom = Math.min(height, bottom + 3);
  const croppedWidth = right - left;
  const croppedHeight = bottom - top;
  let canvas = source;
  if (croppedWidth !== width || croppedHeight !== height) {
    canvas = document.createElement('canvas');
    canvas.width = croppedWidth;
    canvas.height = croppedHeight;
    const croppedContext = canvas.getContext('2d');
    croppedContext.imageSmoothingEnabled = false;
    croppedContext.drawImage(source, left, top, croppedWidth, croppedHeight,
      0, 0, croppedWidth, croppedHeight);
  }

  // Canvas starts at the top left; PDF images start at the bottom left. Use
  // actual integer canvas dimensions, including their fractional-size rounding.
  return {
    canvas,
    x: exportBox.x + exportBox.width * left / width,
    y: exportBox.y + exportBox.height * (height - bottom) / height,
    width: exportBox.width * croppedWidth / width,
    height: exportBox.height * croppedHeight / height,
  };
}
