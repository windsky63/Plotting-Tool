import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import usePageRotationShortcuts from './usePageRotationShortcuts';

test('rotation shortcuts respect directions, disabled state and editable fields', () => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), onChange = jest.fn();
  function Harness(props) { usePageRotationShortcuts({angle: 10, onChange, ...props}); return <input />; }
  const press = (target, code, options = {}) => act(() => target.dispatchEvent(
    new KeyboardEvent('keydown', {code, altKey: true, bubbles: true, cancelable: true, ...options})));
  try {
    act(() => root.render(<Harness />));
    press(document, 'KeyQ'); expect(onChange).toHaveBeenLastCalledWith(-80);
    press(document, 'KeyE'); expect(onChange).toHaveBeenLastCalledWith(100);
    onChange.mockClear();
    press(container.querySelector('input'), 'KeyE');
    press(document, 'KeyE', {altKey: false});
    press(document, 'KeyE', {ctrlKey: true});
    press(document, 'KeyE', {repeat: true});
    act(() => root.render(<Harness disabled />));
    press(document, 'KeyE'); expect(onChange).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); container.remove(); }
});
