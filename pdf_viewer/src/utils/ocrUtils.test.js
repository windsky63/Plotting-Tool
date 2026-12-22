import { OCRUtils } from './ocrUtils';

describe('OCRUtils cached PDF snapshot geometry', () => {
  test('maps rotated snapshot selection to its original image pixels', () => {
    const page = document.createElement('div');
    page.dataset.viewRotation = '90';
    const image = document.createElement('img');
    image.dataset.pdfPageSnapshot = 'true';
    Object.defineProperties(image, {
      naturalWidth: {value: 1600}, naturalHeight: {value: 2400},
      offsetWidth: {value: 800}, offsetHeight: {value: 1200},
    });
    image.getBoundingClientRect = () => ({left: 100, top: 50, width: 1200, height: 800});
    page.append(image);
    const utils = new OCRUtils({current: {1: page}}, 1, 1, {current: new Map()});
    expect(utils.getViewportGeometry().scaleX).toBe(0.5);
    const client = utils.canvasToClient(200, 400);
    expect(client.x).toBeCloseTo(1100);
    expect(client.y).toBeCloseTo(150);
    const point = utils.clientToCanvas(client.x, client.y);
    expect(point.x).toBeCloseTo(200);
    expect(point.y).toBeCloseTo(400);
    expect(utils.clientToCanvas(99, 49)).toBeNull();
    const handles = utils.getResizeHandles({x: 0, y: 0, width: 1, height: 1});
    expect(handles.tl.x).toBeCloseTo(1296);
    expect(handles.tl.y).toBeCloseTo(46);
  });
  test('uses the snapshot image instead of an annotation SVG', () => {
    const page = document.createElement('div');
    const snapshot = document.createElement('img');
    snapshot.setAttribute('data-pdf-page-snapshot', 'true');
    Object.defineProperty(snapshot, 'naturalWidth', { value: 2000 });
    Object.defineProperty(snapshot, 'naturalHeight', { value: 1200 });
    snapshot.getBoundingClientRect = () => ({
      left: 100,
      top: 50,
      width: 1000,
      height: 600,
      right: 1100,
      bottom: 650
    });
    const overlaySvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlaySvg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
    page.append(snapshot, overlaySvg);

    const utils = new OCRUtils({ current: { 1: page } }, 1, 1, { current: new Map() });
    const geometry = utils.getViewportGeometry();

    expect(geometry.mode).toBe('snapshot');
    expect(geometry.element).toBe(snapshot);
    expect(geometry.internalWidth).toBe(2000);
    expect(geometry.scaleX).toBe(0.5);
    expect(utils.clientToCanvas(600, 350)).toEqual({ x: 1000, y: 600 });
  });
});

describe('temporary OCR canvas lifetime', () => {
  afterEach(() => jest.restoreAllMocks());

  const setup = (mode, render = () => ({ promise: Promise.resolve() })) => {
    const source = document.createElement('canvas');
    source.width = 800;
    source.height = 600;
    const drawImage = jest.fn();
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage });
    jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,encoded');
    const createElement = document.createElement.bind(document);
    let temporary;
    jest.spyOn(document, 'createElement').mockImplementation((tag, ...args) => {
      const element = createElement(tag, ...args);
      if (tag === 'canvas') temporary = element;
      return element;
    });
    const page = { getViewport: () => ({ width: 800, height: 600 }), render };
    const utils = new OCRUtils({ current: {} }, 1, 1, { current: new Map([[1, page]]) });
    jest.spyOn(utils, 'getViewportGeometry').mockReturnValue({
      mode, element: source, rect: { width: 800, height: 600 }, internalWidth: 800, internalHeight: 600
    });
    return { utils, source, drawImage, temporary: () => temporary };
  };

  test.each(['canvas', 'snapshot'])('releases %s crop pixels after encoding and preserves the displayed page', async mode => {
    const { utils, source, temporary } = setup(mode);
    expect(await utils.getRegionBase64({ x: 0, y: 0, width: 100, height: 80 })).toBe('encoded');
    expect([temporary().width, temporary().height]).toEqual([0, 0]);
    expect([source.width, source.height]).toEqual([800, 600]);
  });

  test('releases pixels when drawing or encoding fails', async () => {
    const { utils, drawImage, temporary } = setup('canvas');
    drawImage.mockImplementation(() => { throw new Error('draw failed'); });
    await expect(utils.getRegionBase64({ width: 100, height: 80 })).rejects.toThrow('draw failed');
    expect([temporary().width, temporary().height]).toEqual([0, 0]);
    drawImage.mockImplementation(() => {});
    HTMLCanvasElement.prototype.toDataURL.mockImplementation(() => { throw new Error('encode failed'); });
    await expect(utils.getRegionBase64({ width: 100, height: 80 })).rejects.toThrow('encode failed');
    expect([temporary().width, temporary().height]).toEqual([0, 0]);
  });

  test('waits for rendering to settle before releasing its pixels, including rejection', async () => {
    let rejectRender;
    const promise = new Promise((resolve, reject) => { rejectRender = reject; });
    const { utils, temporary } = setup('snapshot', () => ({ promise }));
    const capture = utils.getRegionBase64({ x: 0, y: 0, width: 100, height: 80 });
    expect(temporary().width).toBe(100);
    rejectRender(new Error('render failed'));
    await expect(capture).rejects.toThrow('render failed');
    expect([temporary().width, temporary().height]).toEqual([0, 0]);
  });
});
