import type { EpisodeProgress, SceneProgress } from '@green-fruit/shared';
import { episodeStagePath, stagePath } from '../links.ts';
import type { LastStage } from './last-stage.ts';

/** 一场的舞台做到哪里了。顶栏、舞台页、分镜页、镜头页和画布用同一句话。 */
export function lookOfStage({ arranged, openings, shotIds, hasPeople }: SceneProgress): {
  text: string;
  /** 地方小的时候写的，没有要紧的为空。 */
  short: string;
  isDone: boolean;
} {
  const short = `${openings}/${shotIds.length}`;
  if (openings > 0) return { text: `${short} 选了开场图`, short, isDone: arranged };
  if (arranged) return { text: '摆过了，还没选开场图', short: '', isDone: true };
  return { text: hasPeople ? '还没摆' : '还没有人出场', short: '', isDone: false };
}

/**
 * 点“舞台”去哪里：正在看的镜头所在的那一场，带上它；不然是上次看的那一场；再不然第一场。进度还没读到、这一集还没有场时，
 * 去只知道是哪一集的那一页。
 */
export function stageTarget({
  episodeId,
  shotId,
  progress,
  last,
}: {
  episodeId: string;
  shotId: string | null;
  progress: EpisodeProgress | null;
  last: LastStage | null;
}): string {
  const scenes = progress?.scenes ?? [];
  const own = shotId && scenes.find(({ shotIds }) => shotIds.includes(shotId));
  if (own) return stagePath(own.sceneId, shotId);
  const seen = scenes.find(({ sceneId }) => sceneId === last?.sceneId);
  if (seen) {
    const shot = last?.shotId && seen.shotIds.includes(last.shotId) ? last.shotId : undefined;
    return stagePath(seen.sceneId, shot);
  }
  const first = scenes.find(({ shotIds }) => shotIds.length > 0) ?? scenes[0];
  return first ? stagePath(first.sceneId) : episodeStagePath(episodeId, shotId ?? undefined);
}
