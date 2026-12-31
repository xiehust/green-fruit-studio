import type { EpisodeProgress, ScriptStep, WorkSummary } from '@green-fruit/shared';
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
import { changesInEpisode, changesInWork } from '../useKeepFresh.ts';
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
  /** 正在做的那一集。没有打开过时是第一集；一集都没有，或者正在看的剧本还没确认时为 null。 */
  episodeId: string | null;
  /** 正在做的那一集对应的剧本。手工建的集没有剧本，为 null。 */
  script: ScriptStep | null;
  progress: EpisodeProgress | null;
  enter: (workId: string, opened?: Opened) => void;
}
/** 打开的是正式的一集，还是剧本里的一集。 */
type Opened = { kind: 'episode' | 'script'; id: string };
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
  useEffect(
    () => enter(workId, episodeId ? { kind: 'episode', id: episodeId } : undefined),
    [enter, workId, episodeId],
  );
}

/** 剧本页打开了剧本里的哪一集。 */
export function useEnterScript(workId: string, scriptEpisodeId: string | null) {
  const { enter } = usePlaceContext();
  useEffect(
    () => enter(workId, scriptEpisodeId ? { kind: 'script', id: scriptEpisodeId } : undefined),
    [enter, workId, scriptEpisodeId],
  );
}

/** 镜头做到哪一步，由这几类决定。 */
const PROGRESS = ['shots', 'jobs', 'choices', 'models'] as const;

/** 属于某部作品的页面。 */
const IN_WORK =
  /^\/(works\/(?!(new|archived)(\/|$))[^/]+|episodes|scenes|shots|characters|looks|locations)(\/|$)/;

export function PlaceProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [entered, setEntered] = useState<string | null>(null);
  /** 每部作品最近打开的一集。去做设定再回来，还是这一集。 */
  const [opened, setOpened] = useState<Record<string, Opened>>({});
  const enter = useCallback((work: string, open?: Opened) => {
    setEntered(work);
    if (open) setOpened((current) => ({ ...current, [work]: open }));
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
    changesInWork(workId, 'works', 'episodes', 'scripts', 'settings', ...PROGRESS),
    ({ active }) => active,
  );
  const { episodeId, script } = locate(summary, opened[workId ?? ''] ?? null);
  const {
    data: progress,
    failed: progressFailed,
    retry: retryProgress,
  } = useBackground<EpisodeProgress>(
    episodeId && `/api/episodes/${episodeId}/progress`,
    changesInEpisode(workId, episodeId, 'works', 'settings', ...PROGRESS),
    ({ shots }) => busiest(shots),
  );
  const failed = summaryFailed || progressFailed;
  const retry = useCallback(() => {
    retrySummary();
    retryProgress();
  }, [retrySummary, retryProgress]);

  const value = useMemo(
    () => ({ isInWork, workId, summary, failed, retry, episodeId, script, progress, enter }),
    [isInWork, workId, summary, failed, retry, episodeId, script, progress, enter],
  );
  return <PlaceContext value={value}>{children}</PlaceContext>;
}

/** 现在做的是哪一集。正式的集和剧本里的一集，确认之后是同一集。 */
function locate(
  summary: WorkSummary | null,
  last: Opened | null,
): Pick<Place, 'episodeId' | 'script'> {
  // 列表还没读到时，先相信页面说的；读到之后，那一集可能已经删掉了。
  if (!summary) return { episodeId: last?.kind === 'episode' ? last.id : null, script: null };
  const { episodes, scripts } = summary;
  const opened = last?.kind === 'script' ? scripts.find(({ id }) => id === last.id) : undefined;
  if (opened) return { episodeId: opened.episodeId, script: opened };
  const episodeId =
    (last?.kind === 'episode' && episodes.find(({ id }) => id === last.id)?.id) ||
    (episodes[0]?.id ?? null);
  const script = episodeId
    ? (scripts.find((one) => one.episodeId === episodeId && one.isCurrent) ??
      scripts.find((one) => one.episodeId === episodeId))
    : // 一集都还没有确认过，就是正在做最近导入的剧本。
      (scripts.find(({ state }) => state !== 'confirmed') ?? scripts[0]);
  return { episodeId, script: script ?? null };
}
