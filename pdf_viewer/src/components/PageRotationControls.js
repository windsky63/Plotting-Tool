import React from 'react';
import {Button, InputNumber, Space} from 'antd';
import {RotateLeftOutlined, RotateRightOutlined, ReloadOutlined} from '@ant-design/icons';
import Tooltip from './ControlTooltip';

export default function PageRotationControls({angle = 0, disabled = true, onChange}) {
  return <Space size={4} role="group" aria-label="页面旋转">
    <Tooltip title="向左旋转90°（Alt+Q）">
      <Button size="small" aria-label="向左旋转90°" icon={<RotateLeftOutlined />} disabled={disabled}
        onClick={() => onChange?.(angle - 90)} />
    </Tooltip>
    <InputNumber size="small" aria-label="页面旋转角度" value={angle} min={-360} max={360}
      step={1} addonAfter="°" style={{width: 104}} disabled={disabled} onChange={onChange} />
    <Tooltip title="向右旋转90°（Alt+E）">
      <Button size="small" aria-label="向右旋转90°" icon={<RotateRightOutlined />} disabled={disabled}
        onClick={() => onChange?.(angle + 90)} />
    </Tooltip>
    <Tooltip title="恢复原方向">
      <Button size="small" aria-label="旋转复位" icon={<ReloadOutlined />} disabled={disabled || !angle}
        onClick={() => onChange?.(0)} />
    </Tooltip>
  </Space>;
}
