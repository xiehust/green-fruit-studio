import type {
  Character,
  SegmentPreview,
  Shot,
  ShotJobs,
  VideoModelOption,
  WorkSettings,
} from '@green-fruit/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import type { Loaded } from '../useLoad.ts';

export interface ShotData {
  shot: Shot;
  characters: Character[];
  jobs: ShotJobs;
  preview: SegmentPreview;
  models: VideoModelOption[];
}

export const jobsUrl = (shotId: string) => `/api/shots/${encodeURIComponent(shotId)}/jobs`;
export const previewUrl = (segmentId: string) => `/api/segments/${segmentId}/preview`;

async function readShot(shotId: string, signal: AbortSignal): Promise<ShotData> {
  const get = <T>(url: string) => api<T>('GET', url, { signal });
  // 任务和模型不用等镜头读到再读。
  const [shot, jobs, models] = await Promise.all([
    get<Shot>(`/api/shots/${encodeURIComponent(shotId)}`),
    get<ShotJobs>(jobsUrl(shotId)),
    get<VideoModelOption[]>('/api/video-models'),
  ]);
  const [preview, { characters }] = await Promise.all([
    get<SegmentPreview>(previewUrl(shot.segment.id)),
    get<WorkSettings>(`/api/works/${shot.work.id}/settings`),
  ]);
  return { shot, characters, jobs, preview, models };
}

/** 读一个镜头要用到的全部内容。换镜头时 latest 还是上一个，直到新的全部读好。 */
export function useShotData(shotId: string) {
  const [result, setResult] = useState<{ shotId: string; state: Loaded<ShotData> } | null>(null);
  const [latest, setLatest] = useState<ShotData | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 变化表示要重新读取
  useEffect(() => {
    const controller = new AbortController();
    readShot(shotId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setLatest(data);
        setResult({ shotId, state: { status: 'ready', data } });
      },
      (error) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiFailure)) throw error;
        setLatest(null);
        setResult({ shotId, state: { status: 'failed', failure: error } });
      },
    );
    return () => controller.abort();
  }, [shotId, attempt]);
  const reload = useCallback(() => {
    setResult(null);
    setAttempt((count) => count + 1);
  }, []);
  const state: Loaded<ShotData> = result?.shotId === shotId ? result.state : { status: 'loading' };
  return { state, latest, reload };
}
