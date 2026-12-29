import type { Change, ChangeKind } from '@green-fruit/shared';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onWrite, readTimeOf } from './api.ts';
import { live } from './live.ts';

/** 正连着服务，变了会马上知道。 */
export const useIsLive = () => useSyncExternalStore(live.watch, live.isLive);

/** 变了的这一处，手上的内容会不会跟着变。 */
export type Affects = (change: Change) => boolean;

type Kinds = readonly ChangeKind[];
const isOneOf = (kinds: Kinds, { kind }: Change) => (kinds as readonly string[]).includes(kind);
/** 和作品无关的变化，或者变的作品太多，other 是 null，每部作品都算。自己还不知道是哪部时也都算。 */
const isIn = (id: string | null, other: string | null) =>
  id === null || other === null || other === id;

/** 只看这几类，不管是哪部作品。 */
export const changesOf =
  (...kinds: Kinds): Affects =>
  (change) =>
    isOneOf(kinds, change);
/** 这部作品里的这几类。 */
export const changesInWork =
  (workId: string | null, ...kinds: Kinds): Affects =>
  (change) =>
    isIn(workId, change.work) && isOneOf(kinds, change);
/** 这一集的这几类，也包括整部作品共用的，例如定稿。 */
export const changesInEpisode =
  (workId: string | null, episodeId: string | null, ...kinds: Kinds): Affects =>
  (change) =>
    isIn(workId, change.work) && isIn(episodeId, change.episode) && isOneOf(kinds, change);
/** 和哪一集都无关的任务：拆剧本、出图和整理提示词。镜头的配音和视频不算。 */
export const plainJobsIn =
  (workId: string): Affects =>
  (change) =>
    isIn(workId, change.work) && change.episode === null && change.kind === 'jobs';

/** 连着变的时候，至少隔这么久才再读一次。 */
const EVERY_MS = 1000;

interface Options {
  /**
   * 手上的内容，要是接口返回的那一份，靠它知道是什么时候读的；由几份拼成的都写上。读到之后、开始听之前变的，也会
   * 补读。null 表示手上还没有。
   */
  loaded: object | null;
  /** 手上还没有，由这里读第一次。 */
  readsFirst?: boolean;
  /** 只在变了的时候读，回来时不读：别处已经读过。 */
  onlyChanges?: boolean;
  every?: number;
  /** 这个页面里任何地方写过之后，也马上重新读。 */
  afterWrites?: boolean;
}

/**
 * 让手上的内容保持最新：回到这个页面、网络恢复，以及服务说变了的时候，都用同一个 read 重新读。
 *
 * - 回来时马上读。两个窗口并排放着时，页面一直看得见，所以点回这个窗口也算回来。
 * - 服务说变了，而且 affects 认为有关时才读。上一次读完才读下一次，连着变时隔 every 毫秒一次，最后一定再读一次。
 *   在变了之后才开始读过的，不再读，所以自己刚保存、已经读过的，不会读两遍。
 * - read 返回 false 表示没有读到。连接断过又好了的，会再读一次。
 */
export function useKeepFresh(
  read: () => Promise<unknown>,
  affects: Affects,
  {
    loaded,
    every = EVERY_MS,
    afterWrites = false,
    readsFirst = false,
    onlyChanges = false,
  }: Options,
) {
  const now = useRef({ affects, every });
  useEffect(() => {
    now.current = { affects, every };
  });
  const [mountedAt] = useState(() => performance.now());
  const first = loaded ? readTimeOf(loaded) : mountedAt;
  /** 手上的内容是什么时候开始读的。换了 read 也接着算。 */
  const known = useRef({ first, at: first });
  useLayoutEffect(() => {
    if (known.current.first !== first) known.current = { first, at: first };
  }, [first]);

  useEffect(() => {
    let isStopped = false;
    let hasFailed = false;
    let startedAt = Number.NEGATIVE_INFINITY;
    /** 知道的变化里，最晚的一处是什么时候变的。 */
    let changedAt = Number.NEGATIVE_INFINITY;
    let reading = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const readNow = async () => {
      clearTimeout(timer);
      timer = undefined;
      const from = performance.now();
      startedAt = from;
      reading += 1;
      try {
        hasFailed = (await read()) === false;
        // 没有读到的已经写在页面上了，不在这里反复试。
        if (!hasFailed) known.current.at = Math.max(known.current.at, from);
        else if (changedAt <= from) changedAt = Number.NEGATIVE_INFINITY;
      } finally {
        reading -= 1;
      }
      schedule();
    };
    const schedule = () => {
      if (isStopped || timer || reading > 0 || changedAt < known.current.at) return;
      if (changedAt === Number.NEGATIVE_INFINITY) return;
      const wait = startedAt + now.current.every - performance.now();
      if (wait <= 0) void readNow();
      else timer = setTimeout(() => void readNow(), wait);
    };
    const note = (at: number) => {
      changedAt = Math.max(changedAt, at);
      schedule();
    };

    const onReturn = () => {
      if (document.visibilityState === 'visible' && !onlyChanges) void readNow();
    };
    window.addEventListener('online', onReturn);
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    if (readsFirst) void readNow();
    const stopListening = live.listen(
      {
        onChange: ({ change, at }) => {
          if (!change || now.current.affects(change)) note(at);
        },
        onLive: () => {
          if (hasFailed) note(performance.now());
        },
      },
      readsFirst ? performance.now() : known.current.at,
    );
    const stopWrites = afterWrites ? onWrite(() => void readNow()) : undefined;
    return () => {
      isStopped = true;
      clearTimeout(timer);
      stopListening();
      stopWrites?.();
      window.removeEventListener('online', onReturn);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [read, readsFirst, afterWrites, onlyChanges]);
}
