import { useEffect, useRef } from 'react';
import { useMatch, useNavigate } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { usePlace } from '../shell/place.tsx';
import { hasUnsaved } from '../unsaved.tsx';
import { EpisodePreview, type ShotChangeBy } from './EpisodePreview.tsx';

/** 自己放过去时，等画面换好、动起来了再换页面。两件事挤在一起，画面会顿一下。 */
const FOLLOW_AFTER_MS = 400;

/** 镜头页下面的窄条：放到哪个镜头，页面就换到哪个。 */
export function ShotPreview() {
  const { episodeId } = usePlace();
  const shotId = useMatch('/shots/:id')?.params.id ?? null;
  const navigate = useNavigate();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 这时人已经换到别的镜头，或者离开了，就不再换。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 见上
  useEffect(() => () => clearTimeout(timer.current), [shotId]);
  if (!episodeId) return null;
  const follow = (next: string, by: ShotChangeBy) => {
    clearTimeout(timer.current);
    if (by === 'person') return void navigate(`/shots/${next}`);
    timer.current = setTimeout(() => {
      // 自己放过去的，不能每换一个镜头就问一次要不要丢掉没保存的内容，也不用都记进后退的记录。
      if (!hasUnsaved()) void navigate(`/shots/${next}`, { replace: true });
    }, FOLLOW_AFTER_MS);
  };
  return (
    <PageBoundary resetKey={episodeId}>
      <EpisodePreview
        episodeId={episodeId}
        currentShotId={shotId}
        onShotChange={follow}
        variant="strip"
      />
    </PageBoundary>
  );
}
