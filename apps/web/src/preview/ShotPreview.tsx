import { useMatch, useNavigate } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { usePlace } from '../shell/place.tsx';
import { useEpisodeShots } from '../shot/EpisodeShots.tsx';
import { EpisodePreview, type ShotChangeBy } from './EpisodePreview.tsx';

/**
 * 分镜页下面的窄条。人在这里选了镜头，页面才换过去；自己放过去的只在左边的列表里标出来。页面不能自己换：
 * 右边有付费按钮，人正要点下去时，它会在原来的位置变成另一个镜头的。
 */
export function ShotPreview() {
  const { episodeId } = usePlace();
  const { setPlaying } = useEpisodeShots();
  const shotId = useMatch('/shots/:id')?.params.id ?? null;
  const navigate = useNavigate();
  if (!episodeId) return null;
  const follow = (next: string, by: ShotChangeBy) => {
    setPlaying(next);
    if (by === 'person') void navigate(`/shots/${next}`);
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
