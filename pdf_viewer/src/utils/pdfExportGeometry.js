// Annotation coordinates use PDF.js's scale=2 viewport, including UserUnit.
// The overlay itself is drawn in the PDF's unrotated, raw page units.
export function getPdfExportGeometry(page, pdfLib) {
  const rawUnit = page.node.lookup(pdfLib.PDFName.of('UserUnit'));
  const value = rawUnit instanceof pdfLib.PDFNumber ? rawUnit.asNumber() : 1;
  const userUnit = Number.isFinite(value) && value > 0 ? value : 1;
  const angle = page.getRotation()?.angle || 0;
  const normalized = ((angle % 360) + 360) % 360;
  const rotationDegrees = normalized % 90 === 0 ? normalized : 0;
  const coordinateScale = 1 / (2 * userUnit);
  return { userUnit, rotationDegrees, coordinateScale };
}
