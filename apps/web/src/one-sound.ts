import { useEffect, useRef } from 'react';

/** 正在出声的那一处，和让它停下的办法。 */
let current: { stop: () => void } | null = null;

/**
 * 同一页里候选、整集预演和配音同时只放一个：这里开始放时，别处停下。
 */
export function useOneSound(playing: boolean, stop: () => void) {
  const latest = useRef(stop);
  useEffect(() => {
    latest.current = stop;
  });
  useEffect(() => {
    if (!playing) return;
    const own = { stop: () => latest.current() };
    const before = current;
    current = own;
    before?.stop();
    return () => {
      if (current === own) current = null;
    };
  }, [playing]);
}
