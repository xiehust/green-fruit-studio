import type { EpisodeProgress, WorkSummary } from '@green-fruit/shared';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { matchPath, useLocation } from 'react-router';
import { ApiFailure, api, onWrite } from '../api.ts';
import { usePolling } from '../usePolling.ts';

/** 现在在哪部作品的哪一集，以及顶栏和侧栏要显示的进度。 */
interface Place {
  workId: string | null;
  /** 没有读到，或者读取失败时为 null。外壳不显示错误，由页面自己说明。 */
  summary: WorkSummary | null;
  /** 正在做的那一集。没有打开过时是第一集，一集都没有时为 null。 */
  episodeId: string | null;
  progress: EpisodeProgress | null;
  enter: (workId: string, episodeId?: string) => void;
}
const PlaceContext = createContext<Place | null>(null);

function usePlaceContext(): Place {
  const place = useContext(PlaceContext);
  if (!place) throw new Error('只能在外壳里使用');
  return place;
}

export const usePlace = (): Omit<Place, 'enter'> => usePlaceContext();

/** 页面读到内容、知道自己属于哪部作品之后调用。地址里没有作品编号的页面才需要。 */
export function useEnterWork(workId: string, episodeId?: string) {
  const { enter } = usePlaceContext();
  useEffect(() => enter(workId, episodeId), [enter, workId, episodeId]);
}

/** 不属于任何作品的页面。 */
const OUTSIDE = ['/', '/works', '/works/new', '/members', '/models/*'];

export function PlaceProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [entered, setEntered] = useState<string | null>(null);
  /** 每部作品最近打开的一集。去做设定再回来，还是这一集。 */
  const [opened, setOpened] = useState<Record<string, string>>({});
  const enter = useCallback((work: string, episode?: string) => {
    setEntered(work);
    if (episode) setOpened((current) => ({ ...current, [work]: episode }));
  }, []);

  const outside = OUTSIDE.some((path) => matchPath(path, pathname));
  const inUrl = matchPath('/works/:id/*', pathname)?.params.id;
  const workId = outside ? null : (inUrl ?? entered);

  const summary = useBackground<WorkSummary>(
    workId && `/api/works/${encodeURIComponent(workId)}/summary`,
    ({ active }) => active,
  );
  const last = opened[workId ?? ''] ?? null;
  // 列表还没读到时，先相信页面说的；读到之后，那一集可能已经删掉了。
  const episodeId = summary
    ? ((summary.episodes.find(({ id }) => id === last) ?? summary.episodes[0])?.id ?? null)
    : last;
  const progress = useBackground<EpisodeProgress>(
    episodeId && `/api/episodes/${episodeId}/progress`,
    ({ shots }) => shots.some((shot) => shot.active),
  );

  const value = useMemo(
    () => ({ workId, summary, episodeId, progress, enter }),
    [workId, summary, episodeId, progress, enter],
  );
  return <PlaceContext value={value}>{children}</PlaceContext>;
}

/**
 * 读取外壳和侧栏里只供查看的内容，并保持更新：任何写操作之后，以及还在变化的时候。
 * 读取失败时保留上次读到的，也不提示，所以不能用来读页面的主要内容，那要用 useLoad。
 */
export function useBackground<T>(
  url: string | null,
  isChanging: (data: T) => boolean = () => false,
): T | null {
  const [loaded, setLoaded] = useState<{ url: string; data: T } | null>(null);
  const current = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    // 只采用最后一次读取的结果，先发后到的不会盖掉新的。
    current.current?.abort();
    if (!url) return;
    const controller = new AbortController();
    current.current = controller;
    try {
      const data = await api<T>('GET', url, { signal: controller.signal });
      if (!controller.signal.aborted) setLoaded({ url, data });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
    }
  }, [url]);
  useEffect(() => {
    void refresh();
    const stop = onWrite(() => void refresh());
    return () => {
      stop();
      current.current?.abort();
    };
  }, [refresh]);
  const data = loaded?.url === url ? loaded.data : null;
  usePolling(data !== null && isChanging(data), refresh);
  return data;
}
