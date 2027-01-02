import {
  EPISODE_TITLE_MAX_LENGTH,
  type Episode,
  episodeLabel,
  seconds,
  type WorkEpisodes,
} from '@green-fruit/shared';
import { Layers } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { canvasPath, cutPath, episodeShotsPath } from '../links.ts';
import { OrderActions } from '../OrderActions.tsx';
import { CreateProblems } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextField } from '../ui/Field.tsx';
import { useCreate } from '../useCreate.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { WorkTabs } from '../WorkTabs.tsx';

/** 一部作品的全部集。 */
export function EpisodesPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/episodes`;
  const { state, reload } = useLoad<WorkEpisodes>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Episodes key={loaded.work.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Episodes({ loaded, url }: { loaded: WorkEpisodes; url: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { work, episodes } = latest;
  useKeepFresh(read, changesInWork(work.id, 'works', 'episodes', 'shots'), { loaded });
  // MV 不分集，镜头在“照歌切”里。
  const [only] = episodes;
  if (work.kind === 'mv' && only) return <Navigate to={cutPath(only.id)} replace />;
  return (
    <Page title={work.name}>
      <WorkTabs workId={work.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
      {episodes.length === 0 ? (
        <EmptyState icon={Layers}>还没有集，先新建一集。</EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>集</th>
              <th>场</th>
              <th>镜头</th>
              <th>镜头总时长</th>
              <th>顺序</th>
            </tr>
          </thead>
          <tbody>
            {episodes.map((episode, index) => {
              const name = episodeLabel(index + 1, episode.title);
              return (
                <tr key={episode.id}>
                  <td>
                    <Link to={canvasPath(episode.id)} className="strong-link">
                      {name}
                    </Link>
                  </td>
                  <td>{episode.scenes}</td>
                  <td>{episode.shots}</td>
                  <td>{seconds(episode.durationMs)} 秒</td>
                  <td>
                    <OrderActions
                      url={`/api/episodes/${episode.id}`}
                      name={name}
                      index={index}
                      siblings={episodes.map((one) => one.id)}
                      warning="里面还有场时不能删除。它的成片设置和导出过的文件会一起删掉，要留的请先下载。"
                      onChanged={refresh}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <NewEpisode url={url} />
    </Page>
  );
}

function NewEpisode({ url }: { url: string }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const { create, busy, problem, earlier } = useCreate<Episode>(url, title);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const created = await create({ title: title.trim() });
    if (created) await navigate(episodeShotsPath(created.id));
  }
  return (
    <form className="panel form" onSubmit={submit} inert={busy}>
      <h2>新建一集</h2>
      <div className="inline-form">
        <TextField
          label="标题（可以不填）"
          value={title}
          onChange={setTitle}
          maxLength={EPISODE_TITLE_MAX_LENGTH}
        />
        <Button type="submit" variant="primary">
          新建
        </Button>
      </div>
      <CreateProblems
        problem={problem}
        earlier={
          earlier && {
            name: episodeLabel(earlier.order, earlier.title),
            path: episodeShotsPath(earlier.id),
          }
        }
      />
    </form>
  );
}
