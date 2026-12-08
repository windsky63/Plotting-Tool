import React from 'react';
import { Dropdown, Select, Tooltip } from 'antd';

// A dropdown is a sibling popup, not a viewport boundary: Tooltip's normal
// overflow handling cannot detect it. Reserve a side for these controls so
// their hints do not occupy the menu above or below the trigger.
const ControlTooltip = React.forwardRef(function ControlTooltip({ children, placement, rootClassName, ...props }, ref) {
  const hasDropdown = React.Children.toArray(children).some(child => (
    React.isValidElement(child) && (child.type === Select || child.type === Dropdown)
  ));

  return (
    <Tooltip
      ref={ref}
      {...props}
      rootClassName={['control-tooltip', rootClassName].filter(Boolean).join(' ')}
      placement={hasDropdown ? 'right' : placement}
      autoAdjustOverflow={hasDropdown ? true : props.autoAdjustOverflow}
    >
      {children}
    </Tooltip>
  );
});

export default ControlTooltip;
