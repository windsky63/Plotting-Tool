/** @jest-environment node */
import { createCanvas } from '@napi-rs/canvas';
import * as PDFLib from 'pdf-lib';
import { inflateSync } from 'zlib';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { cropPdfAnnotationCanvas } from './cropPdfAnnotationCanvas';

const box = { x: 17, y: -9, width: 100.25, height: 60.75 };
const makeCanvas = () => createCanvas(1, 1);
const pixels = c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data;

beforeEach(() => { global.document = { createElement: makeCanvas }; });
afterEach(() => { delete global.document; });

test('cropping keeps antialiased pixels and maps top-left pixels to an offset PDF box', () => {
  const source = createCanvas(201, 121);
  const ctx = source.getContext('2d');
  ctx.fillStyle = 'rgba(255,0,0,0.5)';
  ctx.fillRect(40, 20, 20, 10);
  const expected = ctx.getImageData(38, 18, 24, 14).data;
  const cropped = cropPdfAnnotationCanvas(source, box);
  expect([cropped.canvas.width, cropped.canvas.height]).toEqual([24, 14]);
  expect(Buffer.from(pixels(cropped.canvas))).toEqual(Buffer.from(expected));
  expect(cropped.x).toBeCloseTo(17 + 100.25 * 38 / 201);
  expect(cropped.y).toBeCloseTo(-9 + 60.75 * (121 - 32) / 121);
  expect(cropped.width).toBeCloseTo(100.25 * 24 / 201);
  expect(cropped.height).toBeCloseTo(60.75 * 14 / 121);
  // The same pixel keeps its absolute PDF coordinate after cropping.
  expect(cropped.x + cropped.width * 2 / 24).toBeCloseTo(17 + 100.25 * 40 / 201);
  expect(cropped.y + cropped.height * 12 / 14).toBeCloseTo(-9 + 60.75 * 101 / 121);
});

test('faint marks across readback strips and at opposite page edges are retained', () => {
  const source = createCanvas(4096, 100);
  const ctx = source.getContext('2d');
  const image = ctx.createImageData(1, 1);
  image.data.set([255, 0, 0, 1]);
  ctx.putImageData(image, 0, 0);
  ctx.putImageData(image, 4095, 99);
  const read = jest.spyOn(ctx, 'getImageData');
  const cropped = cropPdfAnnotationCanvas(source, box);
  expect(cropped.canvas).toBe(source);
  expect(cropped).toMatchObject(box);
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(read.mock.calls.every(([, , w, h]) => w * h * 4 <= 1024 * 1024)).toBe(true);
});

test.each([[0, 0], [39, 0], [0, 29], [39, 29]])('marks at canvas corner %s,%s are never clipped', (x, y) => {
  const source = createCanvas(40, 30);
  source.getContext('2d').fillRect(x, y, 1, 1);
  const cropped = cropPdfAnnotationCanvas(source, { x: 0, y: 0, width: 40, height: 30 });
  expect([cropped.canvas.width, cropped.canvas.height]).toEqual([3, 3]);
  expect(Array.from(pixels(cropped.canvas)).filter((_, i) => i % 4 === 3).filter(Boolean)).toEqual([255]);
});

// Exercise the production embed/release/draw block, including PNG alpha and the
// PDF image matrix, rather than duplicating that block in this test.
const exporter = fs.readFileSync(path.join(__dirname, '../services/pdf/createAnnotatedPdfExporter.js'), 'utf8');
const start = exporter.indexOf('// Keep the exact same lossless PNG pixels');
const embedBlock = exporter.slice(start, exporter.indexOf('completedExportPages += 1;', start));

async function exportOverlay(source) {
  const releaseWidth = jest.spyOn(source, 'width', 'set');
  const doc = await PDFLib.PDFDocument.create();
  const page = doc.addPage([120, 80]);
  const context = { annotCanvas: source, cropPdfAnnotationCanvas, exportBox: box,
    pdfDoc: doc, pages: [page], pageIndex: 0,
    canvasToPngBytes: async canvas => new Uint8Array(canvas.toBuffer('image/png')) };
  vm.createContext(context);
  await vm.runInContext(`(async () => { ${embedBlock} })()`, context);
  return { doc, page, releaseWidth };
}

test('exporter embeds cropped RGB and alpha, releases canvases and writes the adjusted matrix', async () => {
  const source = createCanvas(201, 121);
  source.getContext('2d').fillStyle = 'rgba(255,0,0,0.5)';
  source.getContext('2d').fillRect(40, 20, 20, 10);
  const expected = source.getContext('2d').getImageData(38, 18, 24, 14).data;
  const { doc, page, releaseWidth } = await exportOverlay(source);
  const image = doc.images[0];
  expect([image.width, image.height]).toEqual([24, 14]);
  expect(image.embedder).toBeUndefined();
  // Native test canvas uses default dimensions for zero; check the assignment.
  expect(releaseWidth).toHaveBeenLastCalledWith(0);
  const stream = doc.context.lookup(image.ref);
  const alpha = doc.context.lookup(stream.dict.get(PDFLib.PDFName.of('SMask')));
  expect(Buffer.from(inflateSync(alpha.getContents())))
    .toEqual(Buffer.from(Array.from(expected).filter((_, i) => i % 4 === 3)));
  const resources = page.node.Resources().lookup(PDFLib.PDFName.of('XObject'), PDFLib.PDFDict);
  expect(resources.entries()).toHaveLength(1);
  const contents = doc.context.lookup(page.node.Contents().get(0));
  const commands = Buffer.from(contents.getUnencodedContents()).toString();
  const matrix = [...commands.matchAll(/([\d.e-]+) 0 0 ([\d.e-]+) ([\d.e-]+) ([\d.e-]+) cm/g)]
    .map(match => match.slice(1).map(Number)).find(values => values[0] !== 1);
  expect(matrix[0]).toBeCloseTo(box.width * 24 / 201);
  expect(matrix[1]).toBeCloseTo(box.height * 14 / 121);
  const translation = [...commands.matchAll(/1 0 0 1 ([\d.e-]+) ([\d.e-]+) cm/g)]
    .map(match => match.slice(1).map(Number)).find(([x, y]) => x !== 0 || y !== 0);
  expect(translation[0]).toBeCloseTo(box.x + box.width * 38 / 201);
  expect(translation[1]).toBeCloseTo(box.y + box.height * 89 / 121);
  expect((await PDFLib.PDFDocument.load(await doc.save())).getPageCount()).toBe(1);
});

test('fully transparent pages skip image embedding and still release their canvas', async () => {
  const source = createCanvas(201, 121);
  expect(cropPdfAnnotationCanvas(source, box)).toBeNull();
  const { doc, releaseWidth } = await exportOverlay(source);
  expect(doc.images).toHaveLength(0);
  expect(releaseWidth).toHaveBeenLastCalledWith(0);
  expect((await PDFLib.PDFDocument.load(await doc.save())).getPageCount()).toBe(1);
});
