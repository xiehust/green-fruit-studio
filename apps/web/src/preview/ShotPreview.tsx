import { useMatch, useNavigate } from 'react-router';
import { PageBoundary } from '../shell/PageBoundary.tsx';
import { usePlace } from '../shell/place.tsx';
import { EpisodePreview } from './EpisodePreview.tsx';

/** 镜头页下面的窄条。放的时候页面不动，主人自己选了别的镜头才换过去，没保存的照常先问。 */
export function ShotPreview() {
  const { episodeId } = usePlace();
  const shotId = useMatch('/shots/:id')?.params.id ?? null;
  const navigate = useNavigate();
  if (!episodeId) return null;
  return (
    <PageBoundary resetKey={episodeId}>
      <EpisodePreview
        episodeId={episodeId}
        currentShotId={shotId}
        onShotChange={(next) => void navigate(`/shots/${next}`)}
        variant="strip"
      />
    </PageBoundary>
  );
}
