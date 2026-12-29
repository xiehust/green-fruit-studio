import type { EpisodeProgress, WorkSummary } from '@green-fruit/shared';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { matchPath, useLocation } from 'react-router';
import { busiest } from '../usePolling.ts';
import { useBackground } from './background.ts';

/** 现在在哪部作品的哪一集，以及顶栏和侧栏要显示的进度。 */
interface Place {
  /** 现在的页面属于某部作品，要显示顶栏。刚打开时可能还不知道是哪一部。 */
  isInWork: boolean;
  workId: string | null;
  /** 还没读到时为 null。 */
  summary: WorkSummary | null;
  /** 顶栏的内容没有读到，正在自己再试。 */
  failed: boolean;
  retry: () => void;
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

/** 属于某部作品的页面。 */
const IN_WORK = /^\/(works\/(?!new(\/|$))[^/]+|episodes|shots|characters|looks|locations)(\/|$)/;

export function PlaceProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [entered, setEntered] = useState<string | null>(null);
  /** 每部作品最近打开的一集。去做设定再回来，还是这一集。 */
  const [opened, setOpened] = useState<Record<string, string>>({});
  const enter = useCallback((work: string, episode?: string) => {
    setEntered(work);
    if (episode) setOpened((current) => ({ ...current, [work]: episode }));
  }, []);

  const isInWork = IN_WORK.test(pathname);
  const inUrl = isInWork ? matchPath('/works/:id/*', pathname)?.params.id : undefined;
  // 记住现在在哪部作品；出了作品就忘掉。镜头、集的地址里看不出是哪部作品，这时宁可先空着，
  // 也不能显示上一部的。
  useEffect(() => {
    if (!isInWork) setEntered(null);
    else if (inUrl) setEntered(inUrl);
  }, [isInWork, inUrl]);
  const workId = isInWork ? (inUrl ?? entered) : null;

  const {
    data: summary,
    failed: summaryFailed,
    retry: retrySummary,
  } = useBackground<WorkSummary>(
    workId && `/api/works/${encodeURIComponent(workId)}/summary`,
    ({ active }) => active,
  );
  const last = opened[workId ?? ''] ?? null;
  // 列表还没读到时，先相信页面说的；读到之后，那一集可能已经删掉了。
  const episodeId = summary
    ? ((summary.episodes.find(({ id }) => id === last) ?? summary.episodes[0])?.id ?? null)
    : last;
  const {
    data: progress,
    failed: progressFailed,
    retry: retryProgress,
  } = useBackground<EpisodeProgress>(
    episodeId && `/api/episodes/${episodeId}/progress`,
    ({ shots }) => busiest(shots),
  );
  const failed = summaryFailed || progressFailed;
  const retry = useCallback(() => {
    retrySummary();
    retryProgress();
  }, [retrySummary, retryProgress]);

  const value = useMemo(
    () => ({ isInWork, workId, summary, failed, retry, episodeId, progress, enter }),
    [isInWork, workId, summary, failed, retry, episodeId, progress, enter],
  );
  return <PlaceContext value={value}>{children}</PlaceContext>;
}
