/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import * as PDFLib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { createVectorAnnotationCanvas } from './vectorAnnotationCanvas';
import { calculateAnnotationDimensions } from './annotationDimensions';
import { calculateAnnotationConnectionPoint } from './annotationConnectionPoint';
import { getFixedA3TenMmFrameSize, isFixedA3TenMmShape } from './pageAnnotationScale';
import { getAnnotationFrameSize } from './textRectangleFrame';
import { getPdfExportGeometry } from './pdfExportGeometry';
import { formatSplitCircleTopText } from './splitCircleTextUtils';

const font = fontkit.create(new Uint8Array(fs.readFileSync(path.join(__dirname,'../../public/fonts/NotoSansSC-VF.ttf')))).getVariation({wght:500});
const source = fs.readFileSync(path.join(__dirname,'../services/pdf/createAnnotatedPdfExporter.js'),'utf8');
const sizing = source.slice(source.indexOf('const calculateAnnotationSize ='),source.indexOf('// 生成带标注的PDF字节数据'));
const start = source.indexOf('const page = pages[pageIndex];',source.indexOf('const generateAnnotatedPDFBytes'));
const drawing = source.slice(start,source.indexOf('// Keep the exact same lossless PNG pixels',start));
const end = source.indexOf('completedExportPages += 1;',start);
const embedding = source.slice(source.indexOf('// Keep the exact same lossless PNG pixels',start),end);

test.each([0,90,180,270])('actual renderer exports all shapes and Chinese as paths at rotation %s', async angle => {
  const doc=await PDFLib.PDFDocument.create();
  const page=doc.addPage([600,400]);page.setRotation(PDFLib.degrees(angle));page.setCropBox(10,20,580,360);
  page.node.set(PDFLib.PDFName.of('UserUnit'),PDFLib.PDFNumber.of(2));
  const shapes=['circle','split-circle','diamond','rectangle','text-rectangle','field-weld','shop-weld','pipe-tag','none'];
  const context={window:{PDFLib},pages:[page],pdfDoc:doc,pageIndex:0,annotationFrameSize:56.7,
    pageAnnotations:shapes.map((borderShape,i)=>({borderShape,text:i%2?'焊口A12':'W18',
      topText:'6"',jointTypeText:'BW',fontSize:34,topFontSize:16,bottomFontSize:30,
      frameSize:56.7,startX:300+i*20,startY:300,endX:400+i*20,endY:450,
      hasLeaderLine:true,color:i%2?'#ff0000':'rgba(0,0,255,0.5)',rotation:30})),
    createAnnotationCanvas:box=>createVectorAnnotationCanvas(font,box,PDFLib),
    calculateAnnotationDimensions,calculateAnnotationConnectionPoint,getFixedA3TenMmFrameSize,
    isFixedA3TenMmShape,getAnnotationFrameSize,getPdfExportGeometry,formatSplitCircleTopText};
  vm.createContext(context);
  await vm.runInContext(`(async()=>{${sizing}\n${drawing}\n${embedding}})()`,context);
  const bytes=await doc.save({useObjectStreams:false});
  const reopened=await PDFLib.PDFDocument.load(bytes);
  const objects=reopened.context.enumerateIndirectObjects();
  expect(objects.filter(([,o])=>o.dict?.get(PDFLib.PDFName.of('Subtype'))?.toString()==='/Image')).toHaveLength(0);
  expect(reopened.getPage(0).getRotation().angle).toBe(angle);
  expect(reopened.getPage(0).getCropBox()).toEqual({x:10,y:20,width:580,height:360});
  expect(bytes.length).toBeGreaterThan(3000);
});

test('transformed paths, transparent fills, round strokes and clipping remain isolated from the base page', async()=>{
  const doc=await PDFLib.PDFDocument.create(),page=doc.addPage([100,80]);
  page.drawRectangle({x:1,y:2,width:5,height:6,color:PDFLib.rgb(0,0,0)});
  const canvas=createVectorAnnotationCanvas(font,{x:10,y:20,width:60,height:40},PDFLib);
  canvas.width=120;canvas.height=80;
  const c=canvas.getContext('2d');c.scale(2,2);c.save();c.translate(3,4);c.rotate(Math.PI/2);
  c.beginPath();c.arc(10,10,3,0,Math.PI*2);c.fillStyle='transparent';c.fill();c.strokeStyle='#f00';c.lineCap='round';c.stroke();c.restore();
  c.font='500 12px sans-serif';c.textAlign='center';c.textBaseline='middle';
  expect(c.measureText('中文W18').width).toBeGreaterThan(c.measureText('W18').width);
  c.fillStyle='#000';c.fillText('中文W18',30,20);canvas.appendToPage(page);
  const streams=doc.context.enumerateIndirectObjects().map(([,o])=>o.getUnencodedContents?.()
    || (o instanceof PDFLib.PDFRawStream ? PDFLib.decodePDFRawStream(o).decode() : null))
    .filter(Boolean).map(b=>Buffer.from(b).toString()).join('\n');
  expect(streams).toContain('0.5 0 0 -0.5 10 60 cm');
  expect(streams).toContain('0 0 120 80 re W n');
  expect(streams).toContain('1 J');
  expect(streams).not.toMatch(/NaN|Infinity/);
  expect((await PDFLib.PDFDocument.load(await doc.save())).getPageCount()).toBe(1);
});

test('unsupported glyphs fail explicitly instead of silently losing annotation text',()=>{
  const c=createVectorAnnotationCanvas(font,{x:0,y:0,width:100,height:100},PDFLib).getContext('2d');
  expect(()=>c.fillText('\u{10FFFF}',10,10)).toThrow('图片标注版');
});
