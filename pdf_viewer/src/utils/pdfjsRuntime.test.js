import { configurePdfJsRuntime, getPdfJsRuntimeInfo, getPdfJsDocumentOptions } from './pdfjsRuntime';

test.each(['https://example.com/luotu/index.html', 'file:///C:/luotu/build/index.html'])(
  'resolves decoder assets beside the app at %s', base => {
    const previous = process.env.PUBLIC_URL;
    const baseElement = document.createElement('base');
    baseElement.href = base;
    document.head.appendChild(baseElement);
    process.env.PUBLIC_URL = '.';
    try {
      expect(getPdfJsDocumentOptions().wasmUrl).toBe(new URL('pdfjs-6.3.289/wasm/', base).href);
    } finally {
      baseElement.remove();
      if (previous === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = previous;
    }
  }
);

describe('PDF.js runtime configuration', () => {
  test('configures a versioned ESM worker and exposes diagnostics', () => {
    const pdfjsApi = {
      version: '6.3.289',
      GlobalWorkerOptions: { workerSrc: '' },
    };
    const workerSrc = '/static/media/pdf.worker.min.abc123.mjs';

    expect(configurePdfJsRuntime(pdfjsApi, workerSrc)).toEqual({
      apiVersion: '6.3.289',
      workerSrc,
    });
    expect(pdfjsApi.GlobalWorkerOptions.workerSrc).toBe(workerSrc);
    expect(getPdfJsRuntimeInfo()).toEqual({
      apiVersion: '6.3.289',
      workerSrc,
    });
    expect(window.__luotuPdfJsRuntime).toEqual({
      apiVersion: '6.3.289',
      workerSrc,
    });
  });

  test('rejects classic JavaScript workers', () => {
    const pdfjsApi = {
      version: '6.3.289',
      GlobalWorkerOptions: { workerSrc: '' },
    };

    expect(() => configurePdfJsRuntime(pdfjsApi, '/pdf.worker.min.js')).toThrow(
      'PDF.js 6 worker must use a .mjs asset',
    );
  });
});
