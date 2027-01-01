import { useEffect, useSyncExternalStore } from 'react';

/** 成片页正选着哪个镜头。它不在地址里，由成片页说一声，顶栏点“舞台”时才到得了那一场。离开成片页就没有了。 */
let chosen: string | null = null;
const listeners = new Set<() => void>();
function set(shotId: string | null) {
  chosen = shotId;
  for (const listener of listeners) listener();
}

export function useShowChosenShot(shotId: string | null) {
  useEffect(() => {
    set(shotId);
    return () => set(null);
  }, [shotId]);
}

export const useChosenShot = (): string | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => chosen,
  );
