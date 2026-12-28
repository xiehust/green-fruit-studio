import {
  EPISODE_TITLE_MAX_LENGTH,
  type Episode,
  type EpisodeProgress,
  episodeLabel,
  type ReferenceSummary,
  SCENE_TIME_MAX_LENGTH,
  type Scene,
  SHOT_SIZE_LABELS,
  SHOT_STAGE_LABELS,
  SHOT_STAGES,
  type Shot,
  type ShotProgress,
  type ShotStage,
  sceneLabel,
  seconds,
  spentCents,
  type WorkSettings,
} from '@green-fruit/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApprovalBadge } from '../ApprovalBadge.tsx';
import { api } from '../api.ts';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { CreateProblems } from '../CreateProblems.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { describeSpending, formatYuan } from '../money.ts';
import { OrderActions } from '../OrderActions.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { confirmLeave, discardUnsaved } from '../unsaved.ts';
import { useCreate } from '../useCreate.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { useVersionedForm } from '../useVersionedForm.ts';

/** 一集里的场和镜头。 */
export function EpisodePage() {
  const { id = '' } = useParams();
  const url = `/api/episodes/${encodeURIComponent(id)}`;
  const { state, reload } = useLoad<Episode>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(episode) => <WithLocations key={episode.id} episode={episode} url={url} />}
    </LoadedView>
  );
}

function WithLocations({ episode, url }: { episode: Episode; url: string }) {
  const { state, reload } = useLoad<WorkSettings>(`/api/works/${episode.work.id}/settings`);
  return (
    <LoadedView state={state} reload={reload}>
      {({ locations }) => <EpisodeEditor loaded={episode} url={url} locations={locations} />}
    </LoadedView>
  );
}

interface TitleForm {
  title: string;
}

function EpisodeEditor({
  loaded,
  url,
  locations,
}: {
  loaded: Episode;
  url: string;
  locations: ReferenceSummary[];
}) {
  // 标题以表单为准，场和镜头以这里为准。
  const { latest, refresh: refreshEpisode, problem } = useLatest(loaded, url);
  const progress = useLatest<EpisodeProgress | null>(null, `${url}/progress`);
  const { refresh: refreshProgress } = progress;
  useEffect(() => {
    void refreshProgress();
  }, [refreshProgress]);
  usePolling(progress.latest?.shots.some((shot) => shot.active) ?? false, refreshProgress);
  const refresh = async () => {
    await Promise.all([refreshEpisode(), refreshProgress()]);
  };
  const [round, setRound] = useState(0);
  const editor = useVersionedForm<Episode, TitleForm>({
    loaded,
    toForm: ({ title }) => ({ title }),
    toChanges: (form, saved) => {
      const title = form.title.trim();
      return { changes: title === saved.title ? {} : { title } };
    },
    send: (body) => api('PATCH', url, { body }),
  });
  return (
    <>
      <p>
        <Link to={`/works/${latest.work.id}/episodes`}>← {latest.work.name}：集和镜头</Link>
      </p>
      <h1>{episodeLabel(latest.order, editor.saved.title)}</h1>
      <RefreshProblem problem={problem || progress.problem} refresh={refresh} />
      {progress.latest?.budgetLimitCents === null && <BudgetMissing workId={latest.work.id} />}
      {progress.latest && progress.latest.shots.length > 0 && (
        <ProgressSummary progress={progress.latest} />
      )}
      <details className="block">
        <summary>修改标题</summary>
        <form
          className="card"
          onSubmit={(event) => {
            event.preventDefault();
            void editor.save();
          }}
        >
          <label>
            标题
            <input
              value={editor.form.title}
              onChange={(event) => editor.edit({ title: event.target.value })}
              maxLength={EPISODE_TITLE_MAX_LENGTH}
            />
          </label>
          <SaveSection
            editor={editor}
            describe={({ title }) => [{ label: '标题', value: title }]}
          />
        </form>
      </details>

      {latest.scenes.length === 0 && (
        <p className="empty">还没有场。先选一个地点，新建一场，再往里加镜头。</p>
      )}
      {latest.scenes.map((scene, index) => (
        <SceneSection
          key={scene.id}
          scene={scene}
          progress={progress.latest}
          index={index}
          siblings={latest.scenes.map((one) => one.id)}
          locations={locations}
          onChanged={refresh}
        />
      ))}
      <NewScene
        key={round}
        url={url}
        workId={latest.work.id}
        locations={locations}
        onCreated={async () => {
          setRound(round + 1);
          await refresh();
        }}
      />
    </>
  );
}

/** 这一集的镜头各做到哪一步，一共花了多少。 */
function ProgressSummary({ progress }: { progress: EpisodeProgress }) {
  const counts = SHOT_STAGES.map((stage) => ({
    stage,
    count: progress.shots.filter((shot) => shot.stage === stage).length,
  })).filter(({ count }) => count > 0);
  const { simulated, real } = progress.spending;
  return (
    <section className="card wide block" aria-label="这一集的进展">
      <p>
        共 {progress.shots.length} 个镜头：
        {counts.map(({ stage, count }) => (
          <span key={stage} className={`badge ${STAGE_TONES[stage]}`}>
            {SHOT_STAGE_LABELS[stage]} {count}
          </span>
        ))}
      </p>
      <p>
        花费 {describeSpending(simulated, true)}
        {spentCents(real) > 0 && `；真实花费 ${describeSpending(real, false)}`}
        <span className="muted">。已删除镜头的花费在作品的“生成记录”里</span>
      </p>
    </section>
  );
}

const STAGE_TONES: Record<ShotStage, string> = {
  incomplete: '',
  no_speech: '',
  not_generated: '',
  to_select: 'none',
  selected: 'approved',
  expired: 'changed',
};

function StageCell({ progress }: { progress: ShotProgress | undefined }) {
  if (!progress) return <span className="muted">…</span>;
  const { shotId, stage, reasons, active, attentionJobId } = progress;
  return (
    <>
      <span className={`badge ${STAGE_TONES[stage]}`}>{SHOT_STAGE_LABELS[stage]}</span>
      {active && <span className="muted">正在生成</span>}
      {attentionJobId && <Link to={`/shots/${shotId}#job-${attentionJobId}`}>有任务等你处理</Link>}
      {reasons.map((reason) => (
        <span key={reason} className="muted reason">
          {reason}
        </span>
      ))}
    </>
  );
}

function SceneSection({
  scene,
  progress,
  index,
  siblings,
  locations,
  onChanged,
}: {
  scene: Scene;
  /** 还没有读到时为 null。 */
  progress: EpisodeProgress | null;
  index: number;
  siblings: string[];
  locations: ReferenceSummary[];
  onChanged: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const { create, busy, problem } = useCreate<Shot>(`/api/scenes/${scene.id}/shots`, null);
  const label = sceneLabel(index + 1, scene.location.name, scene.time);
  const total = scene.shots.reduce((sum, shot) => sum + shot.durationMs, 0);

  async function addShot() {
    // 建好后会离开这一页，所以先确认，不要建好了才问。
    if (!confirmLeave()) return;
    const shot = await create({});
    if (!shot) return;
    discardUnsaved();
    await navigate(`/shots/${shot.id}`);
  }
  return (
    <section className="block" aria-label={label}>
      <div className="title-row">
        <h2>
          {label}{' '}
          <ApprovalBadge
            status={scene.location.status}
            disabled={scene.location.disabledAt !== null}
          />
        </h2>
        <OrderActions
          url={`/api/scenes/${scene.id}`}
          name={`第 ${index + 1} 场`}
          index={index}
          siblings={siblings}
          warning="里面还有镜头时不能删除。"
          onChanged={onChanged}
        />
      </div>
      {scene.shots.length === 0 ? (
        <p className="empty">还没有镜头。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>镜头</th>
              <th>景别</th>
              <th>时长</th>
              <th>出场</th>
              <th>台词</th>
              <th>动作</th>
              <th>进展</th>
              <th>花费</th>
              <th>顺序</th>
            </tr>
          </thead>
          <tbody>
            {scene.shots.map((shot, position) => (
              <tr key={shot.id}>
                <td>
                  <Link to={`/shots/${shot.id}`} className="nowrap">
                    镜头 {shot.number}
                  </Link>
                </td>
                <td className="nowrap">{shot.size ? SHOT_SIZE_LABELS[shot.size] : '—'}</td>
                <td className="nowrap">{seconds(shot.durationMs)} 秒</td>
                <td>{shot.cast.join('、') || '—'}</td>
                <td className="nowrap">{shot.lineCount > 0 ? `${shot.lineCount} 句` : '—'}</td>
                <td>{shot.action || <span className="muted">还没有填写</span>}</td>
                <td>
                  <StageCell progress={progress?.shots.find((one) => one.shotId === shot.id)} />
                </td>
                <td className="nowrap">
                  {spentCents(shot.spending.simulated) > 0
                    ? `${formatYuan(spentCents(shot.spending.simulated))}（模拟）`
                    : '—'}
                </td>
                <td>
                  <OrderActions
                    url={`/api/shots/${shot.id}`}
                    name={`镜头 ${shot.number}`}
                    index={position}
                    siblings={scene.shots.map((one) => one.id)}
                    warning="它的台词也会一起删除，不能恢复。生成过的配音、视频和花费仍然保留在“生成记录”里。"
                    onChanged={onChanged}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <CreateProblems problem={problem} earlier={null} />
      <div className="actions below">
        <button type="button" disabled={busy} onClick={() => void addShot()}>
          新建镜头
        </button>
        <span className="muted">
          共 {seconds(total)} 秒。镜头的编号固定不变，删掉的编号不会再用。
        </span>
      </div>
      <details className="below">
        <summary>修改地点和时间</summary>
        <SceneEditor scene={scene} locations={locations} onSaved={onChanged} />
      </details>
    </section>
  );
}

interface SceneForm {
  locationId: string;
  time: string;
}

function SceneEditor({
  scene,
  locations,
  onSaved,
}: {
  scene: Scene;
  locations: ReferenceSummary[];
  onSaved: () => Promise<void>;
}) {
  const editor = useVersionedForm<Scene, SceneForm>({
    loaded: scene,
    toForm: ({ locationId, time }) => ({ locationId, time }),
    toChanges: (form, saved) => {
      const next = { locationId: form.locationId, time: form.time.trim() };
      const changed = Object.entries(next).filter(
        ([field, value]) => value !== saved[field as keyof SceneForm],
      );
      return { changes: Object.fromEntries(changed) };
    },
    send: async (body) => {
      try {
        return await api<Scene>('PATCH', `/api/scenes/${scene.id}`, { body });
      } finally {
        void onSaved();
      }
    },
  });
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
      <SceneFields form={editor.form} onChange={editor.edit} locations={locations} />
      <SaveSection
        editor={editor}
        describe={({ location, time }) => [
          { label: '地点', value: location.name },
          { label: '时间和光线', value: time },
        ]}
      />
    </form>
  );
}

function SceneFields({
  form,
  onChange,
  locations,
}: {
  form: SceneForm;
  onChange: (form: SceneForm) => void;
  locations: ReferenceSummary[];
}) {
  return (
    <>
      <label>
        地点
        <select
          value={form.locationId}
          onChange={(event) => onChange({ ...form, locationId: event.target.value })}
          required
        >
          <option value="">请选择</option>
          {locations.map((location) => (
            <option
              key={location.id}
              value={location.id}
              disabled={location.disabledAt !== null && location.id !== form.locationId}
            >
              {location.name}
              {location.disabledAt && '（已停用）'}
              {location.status === 'none' && '（还没定稿）'}
            </option>
          ))}
        </select>
      </label>
      <label>
        时间和光线
        <input
          value={form.time}
          onChange={(event) => onChange({ ...form, time: event.target.value })}
          maxLength={SCENE_TIME_MAX_LENGTH}
          placeholder="例如：雨夜，站灯昏黄"
        />
      </label>
    </>
  );
}

function NewScene({
  url,
  workId,
  locations,
  onCreated,
}: {
  url: string;
  workId: string;
  locations: ReferenceSummary[];
  onCreated: () => Promise<void>;
}) {
  const [form, setForm] = useState<SceneForm>({ locationId: '', time: '' });
  const { create, busy, problem, earlier } = useCreate<Scene>(`${url}/scenes`, form);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const created = await create({ locationId: form.locationId, time: form.time.trim() });
    if (created) await onCreated();
  }
  if (locations.length === 0) {
    return (
      <p className="notice warning">
        这部作品还没有地点，<Link to={`/works/${workId}/locations/new`}>先新建一个地点</Link>
        ，才能新建场。
      </p>
    );
  }
  return (
    <form className="card" onSubmit={submit} inert={busy}>
      <h2>新建一场</h2>
      <SceneFields form={form} onChange={setForm} locations={locations} />
      <CreateProblems
        problem={problem}
        earlier={
          earlier && {
            name: [earlier.location.name, earlier.time].filter(Boolean).join(' · '),
            path: window.location.pathname,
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
