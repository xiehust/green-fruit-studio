import { useSyncExternalStore } from 'react';

/** 每一集上次看的是哪一场的舞台、哪个镜头。关掉浏览器之后还在，再点顶栏的“舞台”就回到那里。 */
export interface LastStage {
  sceneId: string;
  shotId: string | null;
}
type All = Readonly<Record<string, LastStage>>;
const KEY = 'last-stage';
/** 只记最近的几集。 */
const KEPT = 50;

function read(): All {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return Object.fromEntries(
      Object.entries(stored as Record<string, LastStage>).flatMap(([id, one]) =>
        typeof one?.sceneId === 'string'
          ? [[id, { sceneId: one.sceneId, shotId: one.shotId ?? null }]]
          : [],
      ),
    );
  } catch {
    return {};
  }
}
let all = read();
const listeners = new Set<() => void>();

export function rememberStage(episodeId: string, last: LastStage) {
  const old = all[episodeId];
  if (old?.sceneId === last.sceneId && old.shotId === last.shotId) return;
  const { [episodeId]: _, ...others } = all;
  all = Object.fromEntries([...Object.entries(others).slice(1 - KEPT), [episodeId, last]]);
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // 浏览器不让存，就只在这次打开的页面里有效。
  }
  for (const listener of listeners) listener();
}

export const useLastStage = (episodeId: string | null): LastStage | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (episodeId && all[episodeId]) || null,
  );
