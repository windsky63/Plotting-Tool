import React, { useRef, useCallback } from 'react';
import { Spin } from 'antd';
import { OnDemandPdfPage as Page } from './OnDemandPdfDocument';
import { SmoothLoader } from './styles/PDFViewerStyles';

// Keep the expensive PDF Canvas independent from annotation/sidebar state.
// Fresh callback props previously allowed react-pdf to redraw cached pages.
const CachedPdfCanvasPage = React.memo(({
  pageNumber,
  renderScale,
  devicePixelRatio,
  onLoadSuccess,
  onRenderSuccess,
  onRenderError
}) => {
  const canvasRef = useRef(null);
  const handleRenderSuccess = useCallback(
    () => {
      if (canvasRef.current) canvasRef.current.dataset.pdfSnapshotScale = String(renderScale / 2);
      onRenderSuccess(pageNumber, renderScale / 2);
    },
    [onRenderSuccess, pageNumber, renderScale]
  );
  const handleRenderError = useCallback(
    error => onRenderError(error, pageNumber),
    [onRenderError, pageNumber]
  );
  return (
    <Page
      canvasRef={canvasRef}
      pageNumber={pageNumber}
      scale={renderScale}
      devicePixelRatio={devicePixelRatio}
      onLoadSuccess={onLoadSuccess}
      onRenderSuccess={handleRenderSuccess}
      onRenderError={handleRenderError}
      renderTextLayer={false}
      renderAnnotationLayer={false}
      loading={(
        <SmoothLoader>
          <Spin size="large" tip="页面加载中..." />
        </SmoothLoader>
      )}
    />
  );
});

CachedPdfCanvasPage.displayName = 'CachedPdfCanvasPage';

export default CachedPdfCanvasPage;
