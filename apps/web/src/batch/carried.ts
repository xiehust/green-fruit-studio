import {
  BATCH_CANDIDATES_MAX,
  type BatchChoice,
  type BatchOptions,
  type BatchQuote,
  type BatchScope,
  VIDEO_MODES,
} from '@green-fruit/shared';
import { useSyncExternalStore } from 'react';
import type { Agreed } from '../PriceHold.tsx';

/** 补齐分两步：第一步只配音时选的做法还没有用上，留给第二步。 */
export interface Carried
  extends Pick<BatchChoice, 'candidates' | 'videoModel' | 'mode' | 'remakeExpired'> {
  /** 上一次做的是什么、多少钱。第二步变成真的花钱时，用来说明刚才是什么。 */
  seen: string;
  /** 只配了音、还没有出视频的段。第二步可以分几次交，它们都交完之前一直带着。 */
  waiting: readonly string[];
  /** 可能过期、第一步已经再出过视频的段。选用新的之前它们仍算过期，先勾掉，免得又花一次钱。 */
  exclude: readonly string[];
  /** 之后打开时看过的价格。没有变过的，再打开不用又停一次。 */
  agreed: Agreed | null;
}
type AllCarried = Readonly<Record<string, Carried>>;

const KEY = 'batch-carried';
/** 换了范围，例如从一场到整集，就不带过去。 */
const keyOf = (scope: BatchScope) => JSON.stringify(scope);

const isIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === 'string');
const isAgreed = (value: Agreed | null | undefined): value is Agreed =>
  typeof value?.text === 'string' &&
  typeof value.key === 'string' &&
  typeof value.isReal === 'boolean' &&
  typeof value.facts === 'object' &&
  typeof value.basis === 'object';

/** 存着的可能是更新之前写的，认不出来就不用。 */
function read(): AllCarried {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
    return Object.fromEntries(
      Object.entries(stored as Record<string, Carried>).flatMap(([key, one]) => {
        const { candidates, videoModel, mode, seen, waiting, exclude, agreed } = one;
        const isKnown =
          Number.isInteger(candidates) &&
          candidates >= 1 &&
          candidates <= BATCH_CANDIDATES_MAX &&
          (videoModel === null || typeof videoModel === 'string') &&
          (mode === null || VIDEO_MODES.includes(mode)) &&
          typeof seen === 'string' &&
          isIds(waiting) &&
          isIds(exclude);
        if (!isKnown) return [];
        const remakeExpired = one.remakeExpired === true;
        return [[key, { ...one, remakeExpired, agreed: isAgreed(agreed) ? agreed : null }]];
      }),
    );
  } catch {
    return {};
  }
}

let all = read();
const listeners = new Set<() => void>();

/** 记下来，或者用 null 忘掉。刷新之后还在，关掉这个窗口就没有了。没有特别选过的不用记。 */
export function carry(scope: BatchScope, next: Carried | null) {
  const isChosen =
    next && (next.candidates !== 1 || next.videoModel || next.mode || next.remakeExpired);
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

/**
 * 记下看过的价格。start 是打开时的选项：下次打开又是它，所以先记它的；还没有记过时，别的选项的也记，说明
 * “刚才是多少”时才不会说成更早的。
 */
export function carrySeen(scope: BatchScope, seen: Agreed, start: string) {
  const carried = carriedOf(scope);
  // 没有 key 的是第一步的，已经写在 seen 里。
  if (!carried || !seen.key || (seen.choice !== start && carried.agreed)) return;
  const agreed: Agreed = { ...seen, before: null, changes: [] };
  if (JSON.stringify(agreed) === JSON.stringify(carried.agreed)) return;
  carry(scope, { ...carried, agreed });
}

/** 交上去之后，留给下一次的。只配了音的，和以前只配了音、这次也没有交的，都还等着出视频；没有就不用再记。 */
export function carriedAfter(
  before: Carried | null,
  options: BatchOptions,
  { items, blocked }: BatchQuote,
  seen: string,
): Carried | null {
  const chosen = items.filter(({ included }) => included);
  const filmed = new Set(chosen.filter(({ video }) => video).map(({ segmentId }) => segmentId));
  // 在别处已经做好的，报价里就没有了。这次没有勾视频时看不出来，先都留着。
  const undone = new Set([...items, ...blocked].map(({ segmentId }) => segmentId));
  const old = (before?.waiting ?? []).filter((id) => options.video === false || undone.has(id));
  const later = chosen.filter(({ videoLater }) => videoLater).map(({ segmentId }) => segmentId);
  const waiting = [...new Set([...old, ...later])].filter((id) => !filmed.has(id));
  if (waiting.length === 0) return null;
  const remade = chosen.filter(({ video }) => video?.remake).map(({ segmentId }) => segmentId);
  const { candidates = 1, videoModel = null, mode = null, remakeExpired = false } = options;
  return {
    ...{ candidates, videoModel, mode, remakeExpired, seen, waiting, agreed: null },
    exclude: [...new Set([...(before?.exclude ?? []), ...remade])],
  };
}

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
export const optionsOf = ({ candidates, videoModel, mode, remakeExpired }: Carried) => ({
  candidates,
  videoModel,
  mode,
  remakeExpired,
});
