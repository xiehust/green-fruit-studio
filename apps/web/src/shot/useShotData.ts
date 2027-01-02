import type {
  OpenedSegmentPreview,
  Shot,
  ShotJobs,
  VideoModelOption,
  WorkSettings,
} from '@green-fruit/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import type { Loaded } from '../useLoad.ts';

/** 单独读取的一样。没有读到时只有用到它的地方不能用，别的照常。 */
export type Part<T> = { data: T; failure: '' } | { data: null; failure: string };

export interface ShotData {
  shot: Shot;
  /** 作品里的角色和地点。 */
  settings: WorkSettings;
  jobs: Part<ShotJobs>;
  preview: Part<OpenedSegmentPreview>;
  models: Part<VideoModelOption[]>;
}

export const shotUrl = (shotId: string) => `/api/shots/${encodeURIComponent(shotId)}`;
export const jobsUrl = (shotId: string) => `/api/shots/${encodeURIComponent(shotId)}/jobs`;
export const previewUrl = (segmentId: string) => `/api/segments/${segmentId}/preview`;
export const settingsUrl = (workId: string) => `/api/works/${workId}/settings`;
export const MODELS_URL = '/api/video-models';

async function readShot(shotId: string, signal: AbortSignal): Promise<ShotData> {
  const get = <T>(url: string) => api<T>('GET', url, { signal });
  const getPart = <T>(url: string): Promise<Part<T>> =>
    get<T>(url).then(
      (data) => ({ data, failure: '' }),
      (error) => {
        if (!(error instanceof ApiFailure)) throw error;
        return { data: null, failure: error.message };
      },
    );
  // 任务和模型不用等镜头读到再读。
  const [shot, jobs, models] = await Promise.all([
    get<Shot>(shotUrl(shotId)),
    getPart<ShotJobs>(jobsUrl(shotId)),
    getPart<VideoModelOption[]>(MODELS_URL),
  ]);
  const [preview, settings] = await Promise.all([
    getPart<OpenedSegmentPreview>(previewUrl(shot.segment.id)),
    get<WorkSettings>(settingsUrl(shot.work.id)),
  ]);
  return { shot, settings, jobs, preview, models };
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
