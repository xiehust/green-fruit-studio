import {
  bySection,
  type Episode,
  type EpisodeProgress,
  type Scene,
  type ShotProgress,
  type ShotSummary,
} from '@green-fruit/shared';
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
import { useBackground } from '../shell/background.ts';
import { usePlace } from '../shell/place.tsx';
import { lookOfShot } from '../stages.ts';
import { changesInEpisode } from '../useKeepFresh.ts';

/** 一个镜头，加上它在哪一场、做到哪一步。 */
export interface ListedShot extends ShotSummary {
  scene: Scene;
  /** 进度比列表晚到，还没读到时没有。 */
  progress: ShotProgress | undefined;
}

interface EpisodeShots {
  episodeId: string | null;
  /** 还没读到时为 null。 */
  episode: Episode | null;
  progress: EpisodeProgress | null;
  /** 全部镜头，按先后。 */
  shots: ListedShot[];
  failed: boolean;
  retry: () => void;
  /** 合成一段或拆开过几次。正在看的镜头要跟着重新读取。 */
  regrouped: number;
  onRegrouped: () => void;
}
const Context = createContext<EpisodeShots | null>(null);

export function useEpisodeShots(): EpisodeShots {
  const value = useContext(Context);
  if (!value) throw new Error('外面缺少 EpisodeShotsProvider');
  return value;
}

/** 这一集的全部镜头。左边的列表和中间的“下一个要处理的”看到的是同一份，有写操作时自己更新。 */
export function EpisodeShotsProvider({ children }: { children: ReactNode }) {
  const { workId, episodeId, progress } = usePlace();
  const {
    data: found,
    failed,
    retry,
  } = useBackground<Episode>(
    episodeId && `/api/episodes/${episodeId}`,
    changesInEpisode(workId, episodeId, 'episodes', 'shots', 'settings'),
  );
  // MV 按歌的段落分组，不按场。
  const episode = useMemo(() => found && bySection(found), [found]);
  // 每个镜头的花费在这一份里。总数变了，就是有的结算了，重新读一次。
  const total = progress && JSON.stringify(progress.spending);
  const seen = useRef(total);
  useEffect(() => {
    const isFirst = seen.current === null;
    if (seen.current === total) return;
    seen.current = total;
    if (!isFirst && total) retry();
  }, [total, retry]);
  const [regrouped, setRegrouped] = useState(0);
  const onRegrouped = useCallback(() => setRegrouped((count) => count + 1), []);
  const value = useMemo(() => {
    const progressOf = new Map(progress?.shots.map((shot) => [shot.shotId, shot]));
    const shots = (episode?.scenes ?? []).flatMap((scene) =>
      scene.shots.map((shot) => ({ ...shot, scene, progress: progressOf.get(shot.id) })),
    );
    return {
      episodeId,
      episode,
      progress,
      shots,
      failed,
      retry,
      regrouped,
      onRegrouped,
    };
  }, [episodeId, episode, progress, failed, retry, regrouped, onRegrouped]);
  return <Context value={value}>{children}</Context>;
}

/** 要主人处理：有任务停着、上次没有生成成功、有候选等着选，或者可能过期。 */
export const isTodo = ({ progress }: Pick<ListedShot, 'progress'>): boolean =>
  progress !== undefined &&
  (progress.attentionJobId !== null ||
    progress.failure !== null ||
    progress.stage === 'to_select' ||
    progress.stage === 'expired');

/** 只有一个候选、可以一起选用的，合成一段的放在一起。 */
export const onlyCandidates = (shots: readonly ListedShot[]): ListedShot[][] => [
  ...Map.groupBy(
    shots.filter(({ progress }) => progress?.onlyCandidate),
    (shot) => shot.segmentId,
  ).values(),
];

/** 还没有选好，也没有要处理的，接着往下做就行。 */
const isUnfinished = ({ progress }: ListedShot) =>
  progress !== undefined && progress.stage !== 'selected' && progress.active === null;

/** 一句话说明要做什么。 */
export const describeTodo = ({ progress }: Pick<ListedShot, 'progress'>): string =>
  progress ? lookOfShot(progress).text : '';

/**
 * 做完这个之后去哪一个：从它后面找起，到结尾再从头找。先找要处理的，没有时再找还没做完的。
 * 都做完了返回 null。
 */
export function nextShot(shots: readonly ListedShot[], currentId: string | null) {
  const at = shots.findIndex((shot) => shot.id === currentId);
  const others = [...shots.slice(at + 1), ...shots.slice(0, Math.max(at, 0))];
  // 合成一段的一起选，所以跳过同一段的。
  const current = shots[at];
  const rest = others.filter((shot) => shot.segmentId !== current?.segmentId);
  return rest.find(isTodo) ?? rest.find(isUnfinished) ?? null;
}

/** 从别处来到分镜这一步时，先打开哪一个。 */
export const firstShot = (shots: readonly ListedShot[]) =>
  nextShot(shots, null) ?? shots[0] ?? null;

/** 直接到要处理的地方。 */
export function shotPath({ id, progress }: Pick<ListedShot, 'id' | 'progress'>): string {
  const jobId = progress?.attentionJobId ?? progress?.failure?.jobId;
  if (jobId) return `/shots/${id}#job-${jobId}`;
  return `/shots/${id}${progress?.stage === 'expired' ? '#next' : ''}`;
}
