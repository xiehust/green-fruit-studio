import {
  BATCH_CANDIDATES_MAX,
  type BatchChoice,
  type BatchScope,
  VIDEO_MODES,
} from '@green-fruit/shared';
import { useSyncExternalStore } from 'react';

/** 补齐分两步：第一步只配音时选的做法还没有用上，留给第二步。 */
export interface Carried extends Pick<BatchChoice, 'candidates' | 'videoModel' | 'mode'> {
  /** 第一步做的是什么、多少钱。第二步变成真的花钱时，用来说明刚才是什么。 */
  seen: string;
}
type AllCarried = Readonly<Record<string, Carried>>;

const KEY = 'batch-carried';
/** 换了范围，例如从一场到整集，就不带过去。 */
const keyOf = (scope: BatchScope) => JSON.stringify(scope);

/** 存着的可能是更新之前写的，认不出来就不用。 */
function read(): AllCarried {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
    return Object.fromEntries(
      Object.entries(stored as Record<string, Carried>).filter(
        ([, { candidates, videoModel, mode, seen }]) =>
          Number.isInteger(candidates) &&
          candidates >= 1 &&
          candidates <= BATCH_CANDIDATES_MAX &&
          (videoModel === null || typeof videoModel === 'string') &&
          (mode === null || VIDEO_MODES.includes(mode)) &&
          typeof seen === 'string',
      ),
    );
  } catch {
    return {};
  }
}

let all = read();
const listeners = new Set<() => void>();

/** 记下来，或者用 null 忘掉。刷新之后还在，关掉这个窗口就没有了。没有特别选过的不用记。 */
export function carry(scope: BatchScope, next: Carried | null) {
  const isChosen = next && (next.candidates !== 1 || next.videoModel || next.mode);
  const carried = isChosen ? next : null;
  const { [keyOf(scope)]: old, ...others } = all;
  if (!old && !carried) return;
  all = carried ? { ...others, [keyOf(scope)]: carried } : others;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // 浏览器不让存，就只在这次打开的页面里有效。
  }
  for (const listener of listeners) listener();
}

export const carriedOf = (scope: BatchScope): Carried | null => all[keyOf(scope)] ?? null;

/** 现在带着的全部，变了会重画。 */
export function useAllCarried(): AllCarried {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => all,
  );
}

/** 报价用的那几项。 */
export const optionsOf = ({ candidates, videoModel, mode }: Carried) => ({
  candidates,
  videoModel,
  mode,
});
