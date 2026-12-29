import type { Episode } from '@green-fruit/shared';
import { Clapperboard, MapPin } from 'lucide-react';
import { Navigate, useParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { useTitle } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { firstShot, shotPath, useEpisodeShots } from '../shot/EpisodeShots.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useLoad } from '../useLoad.ts';

/** 从“分镜”这一步进来：直接打开要处理的那个镜头。还没有镜头时说明从哪里开始。 */
export function EpisodeShotsPage() {
  const { id = '' } = useParams();
  useTitle('分镜');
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
  // 知道是哪部作品的哪一集之后，左边的列表和进度才开始读。
  useEnterWork(work.id, id);
  const { episode, progress, shots, failed, retry } = useEpisodeShots();
  if (episode?.id !== id || (shots.length > 0 && !progress)) {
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
  const first = firstShot(shots);
  if (first) return <Navigate to={shotPath(first)} replace />;
  return (
    <div className="workspace-main without-inspector" tabIndex={-1}>
      <h1>分镜</h1>
      {episode.scenes.length === 0 ? (
        <EmptyState icon={MapPin}>
          还没有场。在左边点“新建一场”，选一个地点，再往里加镜头。
        </EmptyState>
      ) : (
        <EmptyState icon={Clapperboard}>还没有镜头。在左边场的名字后面点 +，新建一个。</EmptyState>
      )}
    </div>
  );
}
