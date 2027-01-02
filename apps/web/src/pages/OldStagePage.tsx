import type { ScenePlace } from '@green-fruit/shared';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { episodeShotsPath, shotPagePath } from '../links.ts';
import { useLoad } from '../useLoad.ts';

/** 以前一场的舞台（ADR 0037）。书签、记录里的链接还会打开它：写着哪个镜头就去那一个，不然去这一场的第一个。 */
export function OldStagePage() {
  const { id = '' } = useParams();
  const [search] = useSearchParams();
  const shotId = search.get('shot');
  return shotId ? <Navigate to={shotPagePath(shotId)} replace /> : <Found sceneId={id} />;
}

function Found({ sceneId }: { sceneId: string }) {
  const { state, reload } = useLoad<ScenePlace>(`/api/scenes/${encodeURIComponent(sceneId)}/place`);
  return (
    <div className="workspace-main without-inspector">
      <LoadedView state={state} reload={reload}>
        {({ episodeId, shotId }) => (
          <Navigate to={shotId ? shotPagePath(shotId) : episodeShotsPath(episodeId)} replace />
        )}
      </LoadedView>
    </div>
  );
}

/** 以前只写着是哪一集的。 */
export function OldEpisodeStagePage() {
  const { id = '' } = useParams();
  const [search] = useSearchParams();
  const shotId = search.get('shot');
  return <Navigate to={shotId ? shotPagePath(shotId) : episodeShotsPath(id)} replace />;
}
