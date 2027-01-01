import {
  type Job,
  type OpeningSnapshot,
  type Picture,
  type PictureChoice,
  type PlateCrop,
  type PlateSide,
  pictureActivity,
  type ScenePictures,
  type ScenePlate,
  type ShotOpening,
} from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { useActivity } from '../useActivity.ts';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { usePolling } from '../usePolling.ts';
import { useSubmission } from '../useSubmission.ts';

/** 给哪一样出：一面空景，或者一个镜头的开场图。 */
export type PictureKey = { kind: 'plate'; side: PlateSide } | { kind: 'opening'; shotId: string };
export const isOf = (key: PictureKey, job: Job): boolean =>
  key.kind === 'plate' ? job.stage?.side === key.side : job.stage?.shotId === key.shotId;

/** 开场图背后的空景：哪张图，取哪一块。 */
export type Behind = Pick<OpeningSnapshot['plate'], 'mediaId'> & {
  crop: PlateCrop;
  /** 空景的宽和高之比。 */
  ratio: number;
};

/** 这一场的空景和开场图。读不到不影响摆舞台，写明就行。 */
export function usePictures(sceneId: string, workId: string, episodeId: string) {
  const url = `/api/scenes/${sceneId}/pictures`;
  const [data, setData] = useState<ScenePictures | null>(null);
  const [problem, setProblem] = useState('');
  const latest = useRef(0);
  const read = useCallback(async () => {
    latest.current += 1;
    const own = latest.current;
    try {
      const answer = await api<ScenePictures>('GET', url);
      if (own !== latest.current) return true;
      setData(answer);
      setProblem('');
      return true;
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (own === latest.current) setProblem(error.message);
      return false;
    }
  }, [url]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  useEffect(() => void read(), [read]);
  useKeepFresh(
    read,
    changesInEpisode(workId, episodeId, 'jobs', 'choices', 'shots', 'settings', 'works'),
    { loaded: data, afterWrites: true },
  );
  const jobs = data?.jobs ?? [];
  usePolling(useActivity(jobs), refresh);
  const submission = useSubmission(url, jobs, read);
  const [isChoosing, setChoosing] = useState(false);
  const [failure, setFailure] = useState('');

  /** 出几张。fingerprint 都用手上看到的，别处变过就会说明。 */
  const draw = (
    keys: readonly PictureKey[],
    { count, note = '', peopleCount = null, reviseJobId = null }: DrawOptions,
    what: string,
  ) => {
    if (!data) return;
    const items = keys.map((key) => ({ ...key, fingerprint: slotOf(data, key)?.fingerprint }));
    void submission.submit(
      { items, count, note, peopleCount, reviseJobId },
      { what, isReal: false },
    );
  };
  const choose = async (key: PictureKey, jobId: string | null) => {
    if (!data) return;
    setChoosing(true);
    setFailure('');
    try {
      const body: PictureChoice = {
        ...{ ...key, jobId },
        replaces: slotOf(data, key)?.choiceId ?? null,
      };
      await api('POST', `${url}/choice`, { body });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setFailure(
        error.uncertain ? `不确定有没有选上，看下面标着哪一张：${error.message}` : error.message,
      );
    }
    await read();
    setChoosing(false);
  };
  return {
    ...{ data, problem, refresh, draw, choose, submission, failure },
    busy: submission.busy || isChoosing,
  };
}
export type Pictures = ReturnType<typeof usePictures>;
export interface DrawOptions {
  count: number;
  note?: string;
  peopleCount?: number | null;
  reviseJobId?: string | null;
}

export const slotOf = (
  { plates, openings }: ScenePictures,
  key: PictureKey,
): ScenePlate | ShotOpening | undefined =>
  key.kind === 'plate'
    ? plates.find(({ side }) => side === key.side)
    : openings.find(({ shotId }) => shotId === key.shotId);
export const chosenOf = ({
  candidates,
  chosen,
}: Pick<ShotOpening, 'candidates' | 'chosen'>): Picture | undefined =>
  candidates.find(({ jobId }) => jobId === chosen);

/** 一个镜头的开场图做到哪里了。 */
export function lookOfOpening(
  opening: ShotOpening | undefined,
  jobs: readonly Job[],
): { text: string; tone: 'ok' | 'run' | 'warn' | undefined } {
  if (!opening) return { text: '', tone: undefined };
  const { chosen, changes, candidates, shotId } = opening;
  const active = pictureActivity(jobs.filter((job) => isOf({ kind: 'opening', shotId }, job)));
  if (active) return active;
  if (chosen) {
    return changes.length > 0 ? { text: '可能过期', tone: 'warn' } : { text: '选好了', tone: 'ok' };
  }
  const fresh = candidates.filter((one) => one.changes.length === 0).length;
  if (fresh > 0) return { text: `${fresh} 张等你选`, tone: 'warn' };
  if (candidates.length > 0) return { text: '出过的对不上了', tone: 'warn' };
  return { text: '还没有出', tone: undefined };
}
