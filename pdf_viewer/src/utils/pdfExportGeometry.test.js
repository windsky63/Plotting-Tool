/** @jest-environment node */
import * as PDFLib from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { calculateAnnotationDimensions } from './annotationDimensions';
import { createCanvas } from '@napi-rs/canvas';
import { getPdfExportGeometry } from './pdfExportGeometry';
import { getFixedA3TenMmFrameSize, isFixedA3TenMmShape } from './pageAnnotationScale';

// Exercise the application's actual drawing code, not a second implementation
// of its coordinate conversions. A label near the page edge exposed both bugs.
const source = fs.readFileSync(path.join(__dirname, '../services/pdf/createAnnotatedPdfExporter.js'), 'utf8');
const sizing = source.slice(source.indexOf('const calculateAnnotationSize ='),
  source.indexOf('// 计算引导线与标注框的最佳连接点'));
const start = source.indexOf('const page = pages[pageIndex];', source.indexOf('const generateAnnotatedPDFBytes'));
const drawing = source.slice(start, source.indexOf('// Keep the exact same lossless PNG pixels', start));

async function render(unit, angle, coordinates, hasLeaderLine = false) {
  const doc = await PDFLib.PDFDocument.create();
  const page = doc.addPage([600, 400]);
  if (unit !== undefined) page.node.set(PDFLib.PDFName.of('UserUnit'), PDFLib.PDFNumber.of(unit));
  page.setRotation(PDFLib.degrees(angle));
  const context = {
    document: { createElement: () => createCanvas(1, 1) },
    createAnnotationCanvas: () => createCanvas(1, 1),
    window: { PDFLib }, pages: [page], pageIndex: 0,
    pageAnnotations: [{ text: 'W18', borderShape: 'circle', fontSize: 34,
      color: '#FF0000', hasLeaderLine, ...coordinates }],
    getPdfExportGeometry, getFixedA3TenMmFrameSize, isFixedA3TenMmShape, calculateAnnotationDimensions,
    getAnnotationFrameSize: a => a?.frameSize || 56.7, annotationFrameSize: 56.7,
    calculateConnectionPoint: a => ({ connectionX: a.endX, connectionY: a.endY }),
  };
  vm.createContext(context);
  vm.runInContext(`${sizing}\n${drawing}\nglobalThis.canvas = annotCanvas;`, context);
  return context.canvas;
}

const pixels = canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;

test.each([false, true])('UserUnit=2 keeps edge labels and leaders visible (leader=%s)', async leader => {
  const canvas = await render(2, 0, { startX: 1600, startY: 600, endX: 1800, endY: 800 }, leader);
  const data = canvas.getContext('2d').getImageData(790, 290, 180, 180).data;
  expect(Array.from(data).some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
});

test.each([[-90, 270], [-180, 180], [-270, 90], [450, 90]])(
  'rotation %s renders identically to %s', async (raw, normalized) => {
    const position = { startX: 400, startY: 700, endX: 400, endY: 700 };
    const actual = await render(1, raw, position);
    const reference = await render(1, normalized, position);
    expect(Buffer.from(pixels(actual))).toEqual(Buffer.from(pixels(reference)));
    expect(Array.from(pixels(actual)).some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
  });

test.each([undefined, 0, -2])('missing/invalid UserUnit %s falls back to one', async unit => {
  const doc = await PDFLib.PDFDocument.create();
  const page = doc.addPage();
  if (unit !== undefined) page.node.set(PDFLib.PDFName.of('UserUnit'), PDFLib.PDFNumber.of(unit));
  expect(getPdfExportGeometry(page, PDFLib)).toEqual({ userUnit: 1, rotationDegrees: 0, coordinateScale: 0.5 });
});

test('default-unit page keeps the same rendered annotation when unit is omitted', async () => {
  const position = { startX: 600, startY: 400, endX: 600, endY: 400 };
  expect(Buffer.from(pixels(await render(undefined, 0, position))))
    .toEqual(Buffer.from(pixels(await render(1, 0, position))));
});
