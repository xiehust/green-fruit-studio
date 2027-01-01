import { ACTIVE_STATUSES, type Voice } from '@green-fruit/shared';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { usePolling } from '../usePolling.ts';

/** 能选的音色和试听。供应商改了、正在做的试听好了，都会变。 */
export function useVoices(loaded: Voice[]) {
  const voices = useLatest(loaded, '/api/voices');
  // 等人处理的不会自己变，在“生成记录”里处理完回来时会再读。
  const isMaking = voices.latest.some(
    ({ sample }) => sample?.pending && ACTIVE_STATUSES.includes(sample.pending.status),
  );
  usePolling(isMaking ? 'busy' : null, voices.refresh);
  // 试听可能是在别的作品里点的，所以不看是哪一部。
  const affects = changesOf('models', ...(isMaking ? (['jobs'] as const) : []));
  useKeepFresh(voices.read, affects, { loaded });
  return voices;
}
