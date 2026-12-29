import { useMatch, useNavigate } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { usePlace } from '../shell/place.tsx';
import { hasUnsaved } from '../unsaved.tsx';
import { EpisodePreview, type ShotChangeBy } from './EpisodePreview.tsx';

/** 镜头页下面的窄条：放到哪个镜头，页面就换到哪个。 */
export function ShotPreview() {
  const { episodeId } = usePlace();
  const shotId = useMatch('/shots/:id')?.params.id ?? null;
  const navigate = useNavigate();
  if (!episodeId) return null;
  const follow = (next: string, by: ShotChangeBy) => {
    // 自己放过去的，不能每换一个镜头就问一次要不要丢掉没保存的内容，也不用都记进后退的记录。
    if (by === 'playing' && hasUnsaved()) return;
    void navigate(`/shots/${next}`, { replace: by === 'playing' });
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
