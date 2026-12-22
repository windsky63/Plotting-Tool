import {useEffect} from 'react';

export default function usePageRotationShortcuts({angle, disabled, onChange}) {
  useEffect(() => {
    const keydown = event => {
      if (disabled || event.defaultPrevented || event.repeat || event.isComposing ||
          !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target?.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
      const key = String(event.key || '').toLowerCase();
      const direction = event.code === 'KeyQ' || key === 'q' ? -1
        : event.code === 'KeyE' || key === 'e' ? 1 : 0;
      if (!direction) return;
      event.preventDefault();
      onChange(angle + direction * 90);
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [angle, disabled, onChange]);
}
