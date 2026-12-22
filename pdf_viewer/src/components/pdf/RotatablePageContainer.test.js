import React, {act, createRef} from 'react';
import {createRoot} from 'react-dom/client';
import RotatablePageContainer from './RotatablePageContainer';

test('reserves rotated space and follows page resizing without replacing the bitmap', () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const previousObserver = global.ResizeObserver;
  let notify;
  global.ResizeObserver = class {
    constructor(callback) { notify = callback; }
    observe() {}
    disconnect() {}
  };
  let width = 800;
  const widthSpy = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => width);
  const heightSpy = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(1200);
  const container = document.createElement('div');
  const root = createRoot(container);
  const ref = createRef();
  const render = angle => act(() => root.render(<RotatablePageContainer ref={ref} viewRotation={angle}>
    <canvas data-testid="bitmap" />
  </RotatablePageContainer>));
  try {
    render(90);
    expect(container.firstChild.style.width).toBe('1200px');
    expect(parseFloat(container.firstChild.style.height)).toBeCloseTo(800);
    expect(ref.current.dataset.viewRotation).toBe('90');
    const bitmap = container.querySelector('canvas');
    render(180);
    expect(container.querySelector('canvas')).toBe(bitmap);
    width = 1000;
    act(() => notify());
    expect(parseFloat(container.firstChild.style.width)).toBeCloseTo(1000);
    render(0);
    expect(ref.current.dataset.viewRotation).toBeUndefined();
    expect(ref.current.style.transform).toBe('');
  } finally {
    act(() => root.unmount());
    widthSpy.mockRestore(); heightSpy.mockRestore();
    global.ResizeObserver = previousObserver;
  }
});
