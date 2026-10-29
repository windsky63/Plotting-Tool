export const PAGE_RENDERING_STORAGE_KEY = 'luotu:page-rendering-mode';

export const DEFAULT_PAGE_RENDERING_MODE = (
  process.env.REACT_APP_TEST_MIRROR === 'true' ||
  process.env.REACT_APP_SERVER_PAGE_CACHE === 'true'
) ? 'server' : 'canvas';

export const normalizePageRenderingMode = mode => (
  mode === 'server' || mode === 'canvas' ? mode : DEFAULT_PAGE_RENDERING_MODE
);
