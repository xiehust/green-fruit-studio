import {
  type EpisodeCanvas,
  type EpisodeProgress,
  episodeLabel,
  SHOT_SIZE_LABELS,
  seconds,
} from '@green-fruit/shared';
import { Clapperboard, MapPin, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { api, onWrite } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { episodeShotsPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useTitle } from '../shell/Page.tsx';
import { useEnterWork, usePlace } from '../shell/place.tsx';
import { ButtonLink, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useRefreshOnReturn } from '../useRefreshOnReturn.ts';
import { Board } from './Board.tsx';
import { planMove } from './moving.ts';
import { Overview } from './Overview.tsx';
import { ReferencePeek } from './ReferencePeek.tsx';
import { ShotPeek } from './ShotPeek.tsx';
import { findSelection, readTarget, type Selection, type Target } from './state.ts';
import { TaskDrawer } from './TaskDrawer.tsx';
import { useRemembered } from './useRemembered.ts';
import './canvas.css';

/** 画布：一集的总览，从这里进入任何一个镜头。 */
export function CanvasPage() {
  const { id = '' } = useParams();
  const url = `/api/episodes/${encodeURIComponent(id)}/canvas`;
  const { state, reload } = useLoad<EpisodeCanvas>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Canvas key={loaded.episode.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Canvas({ loaded, url }: { loaded: EpisodeCanvas; url: string }) {
  const { latest, refresh, problem } = useLatest(loaded, url);
  const { episode } = latest;
  useEnterWork(episode.work.id, episode.id);
  useTitle(`画布 · ${episodeLabel(episode.order, episode.title)}`);
  // 内容只在改过之后、和回到这个页面时重新读；正在生成时，只跟着顶栏刷新进度。
  useEffect(() => onWrite(() => void refresh()), [refresh]);
  useRefreshOnReturn(refresh);
  const progress = useProgress(episode.id, latest.progress);

  const [params, setParams] = useSearchParams();
  const target = readTarget(params);
  const selection = findSelection(latest, target);
  const select = useCallback(
    (next: Target) => void setParams(next ? { [next.kind]: next.id } : {}, { replace: true }),
    [setParams],
  );
  const navigate = useNavigate();
  const open = useCallback((shotId: string) => void navigate(`/shots/${shotId}`), [navigate]);
  const { move, problem: moveProblem } = useMove(latest);
  const [isPanelOpen, setPanelOpen] = useRemembered('canvas-panel', true);
  const isEmpty = episode.scenes.length === 0;
  return (
    <div className={classes('canvas-page', !isPanelOpen && 'wide')}>
      <h1 className="visually-hidden">画布：{episodeLabel(episode.order, episode.title)}</h1>
      <section className="canvas-stage" aria-label="画布">
        {isEmpty ? (
          <EmptyState
            icon={MapPin}
            action={
              <ButtonLink to={episodeShotsPath(episode.id)} variant="primary" icon={Clapperboard}>
                去新建场和镜头
              </ButtonLink>
            }
          >
            这一集还没有场和镜头。
          </EmptyState>
        ) : (
          <Board
            canvas={latest}
            progress={progress}
            target={target}
            onSelect={select}
            onOpen={open}
            onMove={move}
          />
        )}
        <div className="canvas-notices">
          <RefreshProblem problem={problem} refresh={refresh} />
          <Problem text={moveProblem} />
        </div>
        {!isPanelOpen && (
          <div className="canvas-reopen">
            <IconButton
              icon={PanelRightOpen}
              label="展开右边一栏"
              variant={undefined}
              onClick={() => setPanelOpen(true)}
            />
          </div>
        )}
      </section>
      {isPanelOpen && (
        <Side
          canvas={latest}
          progress={progress}
          selection={selection}
          onSelect={select}
          onClose={() => setPanelOpen(false)}
        />
      )}
      <TaskDrawer episodeId={episode.id} progress={progress} />
    </div>
  );
}

/**
 * 这一集的进度。生成途中顶栏一直在刷新，直接用它的，不另外再读一份；画布自己重新读过之后，用画布的。
 * 总之哪一份后读到就用哪一份。
 *
 * 两份不一样，说明别的窗口有了变化而顶栏还不知道，例如那边正在生成。让顶栏也重新读，它才会开始刷新。
 */
function useProgress(episodeId: string, loaded: EpisodeProgress): EpisodeProgress {
  const place = usePlace();
  const { retry } = place;
  const live = place.episodeId === episodeId ? place.progress : null;
  const [newest, setNewest] = useState({ loaded, live, progress: loaded });
  if (newest.loaded !== loaded) setNewest({ loaded, live, progress: loaded });
  else if (live && newest.live !== live) setNewest({ loaded, live, progress: live });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在画布重新读过之后核对一次
  useEffect(() => {
    if (live && JSON.stringify(live) !== JSON.stringify(loaded)) retry();
  }, [loaded]);
  return newest.progress;
}

/** 改一个镜头在这一场里的先后：说清楚会影响什么，确认之后才改。 */
function useMove({ episode }: EpisodeCanvas) {
  const confirm = useConfirm();
  const { run, problem } = useAction();
  const [blocked, setBlocked] = useState('');
  const move = async (shotId: string, to: number) => {
    const scene = episode.scenes.find(({ shots }) => shots.some(({ id }) => id === shotId));
    const plan = scene && planMove(scene.shots, shotId, to);
    setBlocked(plan?.kind === 'blocked' ? plan.reason : '');
    if (plan?.kind !== 'move') return;
    if (!(await confirm(plan.question))) return;
    await run('移动', async () => {
      await api('POST', `/api/shots/${shotId}/move`, { body: { after: plan.after } });
      notify(plan.done);
    });
  };
  return { move, problem: blocked || problem };
}

/** 右边一栏：选中的镜头或定稿；都没有选时，写这一集做到哪里、下一步做什么。 */
function Side({
  canvas,
  progress,
  selection,
  onSelect,
  onClose,
}: {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  selection: Selection | null;
  onSelect: (target: Target) => void;
  onClose: () => void;
}) {
  const { title, note } = useMemo(() => describe(canvas, selection), [canvas, selection]);
  return (
    <section className="inspector canvas-side" aria-label={title}>
      <header className="canvas-side-header">
        <h2 className="cut">{title}</h2>
        <span className="muted cut">{note}</span>
        <IconButton icon={PanelRightClose} label="收起右边一栏" size="small" onClick={onClose} />
      </header>
      {selection?.kind === 'shot' ? (
        <ShotPeek
          key={selection.shot.id}
          canvas={canvas}
          selection={selection}
          progress={progress.shots.find(({ shotId }) => shotId === selection.shot.id)}
          onSelect={onSelect}
        />
      ) : selection ? (
        <ReferencePeek canvas={canvas} reference={selection.reference} onSelect={onSelect} />
      ) : (
        <Overview canvas={canvas} progress={progress} onSelect={onSelect} />
      )}
    </section>
  );
}

function describe({ episode }: EpisodeCanvas, selection: Selection | null) {
  if (!selection) return { title: episodeLabel(episode.order, episode.title), note: '' };
  if (selection.kind === 'reference') return { title: selection.reference.name, note: '' };
  const { size, durationMs, number } = selection.shot;
  const note = [size && SHOT_SIZE_LABELS[size], `${seconds(durationMs)} 秒`];
  return { title: `镜头 ${number}`, note: note.filter(Boolean).join(' · ') };
}
