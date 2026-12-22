import { useEffect } from 'react';
import { notification } from 'antd';

export default function useUpdateNotices() {
  useEffect(() => {
    if (typeof EventSource === 'undefined' || window.location.protocol === 'file:') return undefined;
    const stream = new EventSource('/api/update-notices/stream');
    const seen = new Set();
    stream.onmessage = event => {
      try {
        const notice = JSON.parse(event.data);
        if (!notice.id || typeof notice.message !== 'string' || seen.has(notice.id)) return;
        seen.add(notice.id);
        if (seen.size > 100) seen.delete(seen.values().next().value);
        notification.warning({
          key: 'luotu-update-notice',
          message: '落图工具更新通知',
          description: notice.message,
          duration: 0,
          placement: 'topRight'
        });
      } catch { /* Ignore malformed notices without interrupting annotation work. */ }
    };
    return () => { stream.close(); notification.destroy('luotu-update-notice'); };
  }, []);
}
