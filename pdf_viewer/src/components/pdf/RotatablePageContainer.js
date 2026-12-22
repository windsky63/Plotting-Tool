import React, {forwardRef, useCallback, useLayoutEffect, useRef, useState} from 'react';
import {PageContainer} from './styles/PDFViewerStyles';
import {normalizeViewRotation} from '../../utils/pageViewRotation';

// Rotate the bitmap and all interaction/annotation layers together. Reserve the
// rotated bounding box so portrait/landscape changes never overlap other pages.
export default forwardRef(function RotatablePageContainer({viewRotation = 0, style, ...props}, ref) {
  const inner = useRef(null);
  const [size, setSize] = useState({width: 0, height: 0});
  const angle = normalizeViewRotation(viewRotation);
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element || !angle) return undefined;
    const measure = () => {
      const next = {width: element.offsetWidth, height: element.offsetHeight};
      setSize(previous => previous.width === next.width && previous.height === next.height ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [angle]);
  const attach = useCallback(element => {
    inner.current = element;
    if (typeof ref === 'function') ref(element);
    else if (ref) ref.current = element;
  }, [ref]);
  if (!angle) return <PageContainer {...props} ref={attach} style={style} />;
  const radians = angle * Math.PI / 180;
  const width = Math.abs(size.width * Math.cos(radians)) + Math.abs(size.height * Math.sin(radians));
  const height = Math.abs(size.width * Math.sin(radians)) + Math.abs(size.height * Math.cos(radians));
  return <div style={{position: 'relative', width, height, marginBottom: 20}}>
    <PageContainer {...props} ref={attach} data-view-rotation={angle}
      style={{...style, position: 'absolute', margin: 0, width: 'max-content',
        left: (width - size.width) / 2, top: (height - size.height) / 2,
        transformOrigin: 'center', transform: `rotate(${angle}deg)`}} />
  </div>;
});
