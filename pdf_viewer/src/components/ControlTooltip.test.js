import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dropdown, Select } from 'antd';
import ControlTooltip from './ControlTooltip';

jest.mock('antd', () => ({
  Select: () => <button>Select</button>,
  Dropdown: () => <button>Dropdown</button>,
  Tooltip: ({ placement, autoAdjustOverflow, title, children }) => (
    <div data-placement={placement} data-adjust={String(autoAdjustOverflow)} title={title}>{children}</div>
  )
}));

test.each([Select, Dropdown, 'button'])('dropdown hints use a side and enable viewport flipping', Control => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    act(() => root.render(
      <ControlTooltip title="Help" placement="bottom" autoAdjustOverflow={false}>
        <Control />
      </ControlTooltip>
    ));
    const dropdown = Control !== 'button';
    expect(container.firstChild.dataset.placement).toBe(dropdown ? 'right' : 'bottom');
    expect(container.firstChild.dataset.adjust).toBe(String(dropdown));
    expect(container.firstChild.title).toBe('Help');
  } finally {
    act(() => root.unmount());
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
