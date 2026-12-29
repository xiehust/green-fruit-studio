import { useCallback, useState } from 'react';

/** 开着还是收起，记在这个浏览器里。浏览器不让保存时，只在这次有效。 */
export function useRemembered(key: string, initial: boolean) {
  const [value, setValue] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? initial : saved === 'open';
    } catch {
      return initial;
    }
  });
  const remember = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(key, next ? 'open' : 'closed');
      } catch {
        // 见上面的说明。
      }
    },
    [key],
  );
  return [value, remember] as const;
}
