import {
  type BatchScope,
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
  type ShotSummary,
  sceneLabel,
  seconds,
  spentCents,
  type WorkSettings,
} from '@green-fruit/shared';
import { Clapperboard, MapPin, Plus, Sparkles } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApprovalBadge } from '../ApprovalBadge.tsx';
import { api } from '../api.ts';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { BatchDialog } from '../batch/BatchDialog.tsx';
import { shotsLabel } from '../batch/words.ts';
import { LoadedView } from '../LoadedView.tsx';
import { VideoThumb } from '../MediaPlayer.tsx';
import { describeBoth, formatYuan } from '../money.ts';
import { OrderActions } from '../OrderActions.tsx';
import { CreateProblems } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Page } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { ACTIVITY_ICONS, ACTIVITY_LABELS, STAGE_LOOKS } from '../stages.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { Select } from '../ui/Select.tsx';
import { discardUnsaved, useConfirmLeave } from '../unsaved.tsx';
import { useCreate } from '../useCreate.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { busiest, usePolling } from '../usePolling.ts';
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
      {({ locations }) => <WithProgress loaded={episode} url={url} locations={locations} />}
    </LoadedView>
  );
}

interface EditorProps {
  loaded: Episode;
  url: string;
  locations: ReferenceSummary[];
}

/**
 * 进展和场一起显示。后读到的话，上面多出一块，下面的按钮会在按下和松开之间挪走，点了没反应。
 * 没有读到进展时照样能编辑，由 EpisodeEditor 说明并重试。
 */
function WithProgress(props: EditorProps) {
  const { state } = useLoad<EpisodeProgress>(`${props.url}/progress`);
  if (state.status === 'loading') return <p className="loading">正在读取…</p>;
  return <EpisodeEditor {...props} loadedProgress={state.status === 'ready' ? state.data : null} />;
}

interface TitleForm {
  title: string;
}

function EpisodeEditor({
  loaded,
  url,
  locations,
  loadedProgress,
}: EditorProps & { loadedProgress: EpisodeProgress | null }) {
  useEnterWork(loaded.work.id, loaded.id);
  // 标题以表单为准，场和镜头以这里为准。
  const { latest, refresh: refreshEpisode, problem } = useLatest(loaded, url);
  const progress = useLatest(loadedProgress, `${url}/progress`);
  const { refresh: refreshProgress } = progress;
  useEffect(() => {
    if (!loadedProgress) void refreshProgress();
  }, [loadedProgress, refreshProgress]);
  usePolling(busiest(progress.latest?.shots ?? []), refreshProgress);
  const refresh = useCallback(async () => {
    await Promise.all([refreshEpisode(), refreshProgress()]);
  }, [refreshEpisode, refreshProgress]);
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
    <Page
      title={episodeLabel(latest.order, editor.saved.title)}
      back={<Link to={`/works/${latest.work.id}/episodes`}>← {latest.work.name}：集和镜头</Link>}
    >
      <RefreshProblem problem={problem || progress.problem} refresh={refresh} />
      {progress.latest?.budgetLimitCents === null && <BudgetMissing workId={latest.work.id} />}
      {progress.latest && progress.latest.shots.length > 0 && (
        <ProgressSummary progress={progress.latest}>
          <FillGaps
            label="补齐整集"
            scope={{ kind: 'episode', id: loaded.id }}
            onChanged={refresh}
          />
        </ProgressSummary>
      )}
      <details className="fold">
        <summary>修改标题</summary>
        <form
          className="panel form"
          onSubmit={(event) => {
            event.preventDefault();
            void editor.save();
          }}
        >
          <TextField
            label="标题"
            value={editor.form.title}
            onChange={(title) => editor.edit({ title })}
            maxLength={EPISODE_TITLE_MAX_LENGTH}
          />
          <SaveSection
            editor={editor}
            describe={({ title }) => [{ label: '标题', value: title }]}
          />
        </form>
      </details>

      {latest.scenes.length === 0 && (
        <EmptyState icon={MapPin}>还没有场。先选一个地点，新建一场，再往里加镜头。</EmptyState>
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
    </Page>
  );
}

/** 这一集的镜头各做到哪一步，一共花了多少。 */
function ProgressSummary({
  progress,
  children,
}: {
  progress: EpisodeProgress;
  children: ReactNode;
}) {
  const counts = SHOT_STAGES.map((stage) => ({
    stage,
    count: progress.shots.filter((shot) => shot.stage === stage).length,
  })).filter(({ count }) => count > 0);
  return (
    <Panel aria-label="这一集的进展" className="episode-progress">
      <div className="stage-strip" aria-hidden="true">
        {progress.shots.map(({ shotId, stage }) => (
          <span key={shotId} className={STAGE_LOOKS[stage].tone} />
        ))}
      </div>
      <div className="badges">
        <strong>{progress.shots.length} 个镜头</strong>
        {counts.map(({ stage, count }) => (
          <StageBadge key={stage} stage={stage}>
            {SHOT_STAGE_LABELS[stage]} {count}
          </StageBadge>
        ))}
      </div>
      <p>
        {describeBoth(progress.spending)}
        <span className="muted">。已删除镜头的花费在作品的“生成记录”里</span>
      </p>
      <div className="actions">{children}</div>
    </Panel>
  );
}

/** 打开报价框，给很多镜头一起配音、出视频。 */
function FillGaps({
  label,
  scope,
  onChanged,
}: {
  label: string;
  scope: BatchScope;
  onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const changed = useCallback(() => void onChanged(), [onChanged]);
  return (
    <>
      <Button icon={Sparkles} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <BatchDialog
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        scope={scope}
        onChanged={changed}
      />
    </>
  );
}

function StageBadge({ stage, children }: { stage: ShotStage; children: ReactNode }) {
  const { tone, icon } = STAGE_LOOKS[stage];
  return (
    <Badge tone={tone} icon={icon}>
      {children}
    </Badge>
  );
}

function StageCell({ progress }: { progress: ShotProgress | undefined }) {
  if (!progress) return <span className="muted">…</span>;
  const { shotId, stage, reasons, active, attentionJobId } = progress;
  return (
    <div className="stage">
      <div className="badges">
        <StageBadge stage={stage}>{SHOT_STAGE_LABELS[stage]}</StageBadge>
        {active && (
          <Badge tone={active === 'paused' ? 'warn' : 'run'} icon={ACTIVITY_ICONS[active]}>
            {ACTIVITY_LABELS[active]}
          </Badge>
        )}
      </div>
      {attentionJobId && (
        <Link to={`/shots/${shotId}#job-${attentionJobId}`} className="attention">
          有任务等你处理
        </Link>
      )}
      {reasons.map((reason) => (
        <span key={reason} className="muted">
          {reason}
        </span>
      ))}
    </div>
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
  const confirmLeave = useConfirmLeave();
  const label = sceneLabel(index + 1, scene.location.name, scene.time);
  const total = scene.shots.reduce((sum, shot) => sum + shot.durationMs, 0);

  async function addShot() {
    // 建好后会离开这一页，所以先确认，不要建好了才问。
    if (!(await confirmLeave())) return;
    const shot = await create({});
    if (!shot) return;
    discardUnsaved();
    await navigate(`/shots/${shot.id}`);
  }
  return (
    <Panel aria-label={label} className="scene">
      <header className="scene-header">
        <h2>{label}</h2>
        <ApprovalBadge
          status={scene.location.status}
          disabled={scene.location.disabledAt !== null}
        />
        <span className="muted">
          {scene.shots.length} 个镜头 · 共 {seconds(total)} 秒
        </span>
        <OrderActions
          url={`/api/scenes/${scene.id}`}
          name={`第 ${index + 1} 场`}
          index={index}
          siblings={siblings}
          warning="里面还有镜头时不能删除。"
          onChanged={onChanged}
        />
      </header>
      {scene.shots.length === 0 ? (
        <EmptyState icon={Clapperboard}>还没有镜头。</EmptyState>
      ) : (
        <table className="table shots">
          <thead>
            <tr>
              <th>镜头</th>
              <th>画面</th>
              <th>进展</th>
              <th>花费</th>
              <th>顺序</th>
            </tr>
          </thead>
          <tbody>
            {scene.shots.map((shot, position) => (
              <ShotRow
                key={shot.id}
                shot={shot}
                progress={progress?.shots.find((one) => one.shotId === shot.id)}
                together={scene.shots.filter(
                  (one) => one !== shot && one.segmentId === shot.segmentId,
                )}
                index={position}
                siblings={scene.shots.map((one) => one.id)}
                onChanged={onChanged}
              />
            ))}
          </tbody>
        </table>
      )}
      <CreateProblems problem={problem} earlier={null} />
      <div className="actions">
        <Button icon={Plus} disabled={busy} onClick={() => void addShot()}>
          新建镜头
        </Button>
        {scene.shots.length > 0 && (
          <FillGaps
            label={`补齐第 ${index + 1} 场`}
            scope={{ kind: 'scene', id: scene.id }}
            onChanged={onChanged}
          />
        )}
        <span className="muted">镜头的编号固定不变，删掉的编号不会再用。</span>
      </div>
      <details className="fold">
        <summary>修改地点和时间</summary>
        <SceneEditor scene={scene} locations={locations} onSaved={onChanged} />
      </details>
    </Panel>
  );
}

function ShotRow({
  shot,
  progress,
  together,
  index,
  siblings,
  onChanged,
}: {
  shot: ShotSummary;
  progress: ShotProgress | undefined;
  /** 和它合成一段的别的镜头。 */
  together: ShotSummary[];
  index: number;
  siblings: string[];
  onChanged: () => Promise<void>;
}) {
  const facts = [
    shot.size && SHOT_SIZE_LABELS[shot.size],
    `${seconds(shot.durationMs)} 秒`,
    ...shot.cast,
    shot.lineCount > 0 && `${shot.lineCount} 句台词`,
    together.length > 0 && `和${shotsLabel(together)} 合成一段`,
  ];
  const { simulated, real } = shot.spending;
  const spent = [
    spentCents(real) > 0 && formatYuan(spentCents(real)),
    spentCents(simulated) > 0 && `${formatYuan(spentCents(simulated))}（模拟）`,
  ].filter(Boolean);
  return (
    <tr>
      <td>
        <div className="shot-cell">
          <VideoThumb videoId={progress?.videoId} atMs={progress?.videoAtMs} />
          <Link to={`/shots/${shot.id}`} className="strong-link">
            镜头 {shot.number}
          </Link>
        </div>
      </td>
      <td>
        <p className="shot-action">{shot.action || <span className="muted">还没有填写</span>}</p>
        <p className="muted">{facts.filter(Boolean).join(' · ')}</p>
      </td>
      <td>
        <StageCell progress={progress} />
      </td>
      <td className="nowrap">{spent.join('，') || '—'}</td>
      <td>
        <OrderActions
          url={`/api/shots/${shot.id}`}
          name={`镜头 ${shot.number}`}
          index={index}
          siblings={siblings}
          warning="它的台词也会一起删除，不能恢复。生成过的配音、视频和花费仍然保留在“生成记录”里。"
          onChanged={onChanged}
        />
      </td>
    </tr>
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
      className="form fold-body"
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
    <div className="columns">
      <Select
        label="地点"
        value={form.locationId}
        required
        options={[
          { value: '', label: '请选择' },
          ...locations.map((location) => ({
            value: location.id,
            label: [
              location.name,
              location.disabledAt && '（已停用）',
              location.status === 'none' && '（还没定稿）',
            ]
              .filter(Boolean)
              .join(''),
            disabled: location.disabledAt !== null && location.id !== form.locationId,
          })),
        ]}
        onChange={(locationId) => onChange({ ...form, locationId })}
      />
      <TextField
        label="时间和光线"
        value={form.time}
        onChange={(time) => onChange({ ...form, time })}
        maxLength={SCENE_TIME_MAX_LENGTH}
        placeholder="例如：雨夜，站灯昏黄"
      />
    </div>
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
      <Notice tone="warning">
        <p>
          这部作品还没有地点，<Link to={`/works/${workId}/locations/new`}>先新建一个地点</Link>
          ，才能新建场。
        </p>
      </Notice>
    );
  }
  return (
    <form className="panel form" onSubmit={submit} inert={busy}>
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
        <Button type="submit" variant="primary">
          新建
        </Button>
      </div>
    </form>
  );
}
