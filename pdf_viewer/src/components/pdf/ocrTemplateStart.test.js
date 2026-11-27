/** @jest-environment node */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const source = fs.readFileSync(path.join(__dirname, '../PDFViewer.js'), 'utf8').replace(/\r\n/g, '\n');
const publisherStart = source.indexOf('const publishCurrentTemplate = useCallback(');
const publisher = source.slice(publisherStart, source.indexOf('  }, [', publisherStart)) + '  });';
const actionStart = source.indexOf("        case 'startOCR':");
const actionEnd = source.indexOf('\n      }\n    };', actionStart);
const action = source.slice(actionStart, actionEnd);

function run(areas = {}, file = {}) {
  const events = [];
  const context = {
    file, currentPage: 3, engine: 'paddleocr', event: { detail: { pages: { type: 'range', start: 2, end: 3 } } },
    latestAreasRef: { current: areas },
    globalOcrRegion: null, globalPipelineArea: null, globalPipeClassArea: null,
    globalDrawingNumberArea: null, globalPageNumberArea: null,
    globalScaffoldArea: null, globalWeldRecognitionArea: null, globalSplitLines: [],
    useCallback: fn => fn, setTemplateUploaded: jest.fn(),
    message: { warning: jest.fn() },
    window: { dispatchEvent: event => events.push(event) },
    CustomEvent: function(type, options) { this.type = type; this.detail = options.detail; },
  };
  vm.createContext(context);
  vm.runInContext(`${publisher}\n(function(){ switch('startOCR'){${action}} })();`, context);
  return { context, events };
}

const region = { x: 0.7, y: 0.8, width: 0.2, height: 0.1 };
test.each([
  ['drawingNumber', 'drawingNumberArea'], ['pipeline', 'pipelineArea'],
  ['pipeClass', 'pipeClassArea'], ['pageNumber', 'pageNumberArea'],
  ['scaffold', 'scaffoldArea'], ['weldRecognition', 'weldRecognitionArea'],
  ['material', 'materialArea'],
])('a %s region with a material table can start recognition', (key, field) => {
  const { context, events } = run({ material: region, [key]: region });
  expect(context.message.warning).not.toHaveBeenCalled();
  const started = events.find(event => event.type === 'start-batch-ocr');
  expect(started.detail.template[field]).toEqual({ ...region, page: 3 });
  expect(started.detail.engine).toBe('paddleocr');
  expect(started.detail.pages).toEqual({ type: 'range', start: 2, end: 3 });
  expect(events.find(event => event.type === 'template-updated').detail).toBe(started.detail.template);
});

test('no configured region stops recognition with an actionable message', () => {
  const { context, events } = run();
  expect(context.message.warning).toHaveBeenCalledWith('请先导入识别模板，或绘制材料表区域');
  expect(events).toHaveLength(0);
});

test.each(['drawingNumber', 'pipeline', 'pipeClass', 'pageNumber', 'scaffold', 'weldRecognition'])(
  '%s without a material table stops with the specific missing-region message', key => {
    const { context, events } = run({ [key]: region });
    expect(context.message.warning).toHaveBeenCalledWith('识别模板缺少材料表区域，请先绘制材料表区域');
    expect(events.some(event => event.type === 'start-batch-ocr')).toBe(false);
  }
);

test('no PDF stops recognition even if a drawing-number region exists', () => {
  const { context, events } = run({ drawingNumber: region }, null);
  expect(context.message.warning).toHaveBeenCalled();
  expect(events).toHaveLength(0);
});
