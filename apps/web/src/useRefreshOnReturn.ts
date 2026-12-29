import { useEffect } from 'react';

/** 网络恢复，或者回到这个页面时，重新读取一次。离开的时候可能已经有了变化。 */
export function useRefreshOnReturn(refresh: () => Promise<void>) {
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('online', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('online', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [refresh]);
}
