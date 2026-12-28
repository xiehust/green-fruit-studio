import {
  EPISODE_TITLE_MAX_LENGTH,
  type Episode,
  episodeLabel,
  seconds,
  type WorkEpisodes,
} from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CreateProblems } from '../CreateProblems.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { OrderActions } from '../OrderActions.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { discardUnsaved, useUnsaved } from '../unsaved.ts';
import { useCreate } from '../useCreate.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { WorkTabs } from '../WorkTabs.tsx';

/** 一部作品的全部集。 */
export function EpisodesPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/episodes`;
  const { state, reload } = useLoad<WorkEpisodes>(url);
  return (
    <>
      <p>
        <Link to="/works">← 全部作品</Link>
      </p>
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Episodes key={loaded.work.id} loaded={loaded} url={url} />}
      </LoadedView>
    </>
  );
}

function Episodes({ loaded, url }: { loaded: WorkEpisodes; url: string }) {
  const { latest, refresh, problem } = useLatest(loaded, url);
  const { work, episodes } = latest;
  return (
    <>
      <h1>{work.name}</h1>
      <WorkTabs workId={work.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
      {episodes.length === 0 ? (
        <p className="empty">还没有集，先新建一集。</p>
      ) : (
        <table>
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
                    <Link to={`/episodes/${episode.id}`}>{name}</Link>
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
                      warning="里面还有场时不能删除。"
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
    </>
  );
}

function NewEpisode({ url }: { url: string }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const { create, busy, problem, earlier } = useCreate<Episode>(url);
  useUnsaved(title.trim() !== '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const created = await create({ title: title.trim() });
    if (!created) return;
    discardUnsaved();
    await navigate(`/episodes/${created.id}`);
  }
  return (
    <form className="card below" onSubmit={submit} inert={busy}>
      <h2>新建一集</h2>
      <label>
        标题（可以不填）
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={EPISODE_TITLE_MAX_LENGTH}
        />
      </label>
      <CreateProblems
        problem={problem}
        earlier={
          earlier && {
            name: episodeLabel(earlier.order, earlier.title),
            path: `/episodes/${earlier.id}`,
          }
        }
      />
      <div className="actions">
        <button type="submit" className="primary">
          新建
        </button>
      </div>
    </form>
  );
}
