import type { Episode } from '@green-fruit/shared';
import { MapPin } from 'lucide-react';
import { Navigate, useParams, useSearchParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { useTitle } from '../shell/Page.tsx';
import { useEnterWork, usePlace } from '../shell/place.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useLoad } from '../useLoad.ts';
import { useLastStage } from './last-stage.ts';
import { stageTarget } from './scenes.ts';

/** 只知道是哪一集时从“舞台”这一步进来：读到有哪些场之后，直接打开该看的那一场。 */
export function EpisodeStagePage() {
  const { id = '' } = useParams();
  useTitle('舞台');
  const { state, reload } = useLoad<Episode>(`/api/episodes/${encodeURIComponent(id)}`);
  if (state.status !== 'ready') {
    return (
      <div className="workspace-main without-inspector">
        <LoadedView state={state} reload={reload}>
          {() => null}
        </LoadedView>
      </div>
    );
  }
  return <Opened key={state.data.id} loaded={state.data} />;
}

function Opened({ loaded: { id, work } }: { loaded: Episode }) {
  useEnterWork(work.id, id);
  const { episodeId, progress, failed, retry } = usePlace();
  const [search] = useSearchParams();
  const last = useLastStage(id);
  if (episodeId !== id || !progress) {
    return (
      <div className="workspace-main without-inspector">
        {failed ? (
          <NotLoaded what="这一集" onRetry={retry} />
        ) : (
          <p className="loading">正在读取…</p>
        )}
      </div>
    );
  }
  if (progress.scenes.length > 0) {
    const shotId = search.get('shot');
    return <Navigate to={stageTarget({ episodeId: id, shotId, progress, last })} replace />;
  }
  return (
    <div className="workspace-main without-inspector" tabIndex={-1}>
      <h1>舞台</h1>
      <EmptyState icon={MapPin}>
        还没有场。在左边点“新建一场”，选一个地点，再往里加镜头，就能摆他们站在哪里。
      </EmptyState>
    </div>
  );
}
