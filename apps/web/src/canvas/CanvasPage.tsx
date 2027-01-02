import {
  bySection,
  type EpisodeCanvas,
  type EpisodeProgress,
  episodeLabel,
  SHOT_SIZE_LABELS,
  seconds,
} from '@green-fruit/shared';
import {
  Clapperboard,
  MapPin,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Scissors,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { BatchDialog } from '../batch/BatchDialog.tsx';
import { shotsLabel } from '../batch/words.ts';
import { LoadedView } from '../LoadedView.tsx';
import { canvasPath, cutPath, episodeShotsPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { usePlayingShot } from '../preview/usePreviewPlayer.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SEGMENT_BOX } from '../segment/regroup.ts';
import { useTitle } from '../shell/Page.tsx';
import { useEnterWork, usePlace } from '../shell/place.tsx';
import { ShotTabs } from '../shot/ShotInspector.tsx';
import { ShotProvider, type ShotTab } from '../shot/ShotProvider.tsx';
import { useUnsavedShots } from '../shot/UnsavedShot.tsx';
import { Button, ButtonLink, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useLocked } from '../ui/locked.ts';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { useAction } from '../useAction.ts';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useRemembered } from '../useRemembered.ts';
import { Board } from './Board.tsx';
import { Drawer } from './Drawer.tsx';
import { type MovePlan, planMove } from './moving.ts';
import { Overview } from './Overview.tsx';
import { type FillQuote, useFillPrices } from './prices.ts';
import { ReferencePeek } from './ReferencePeek.tsx';
import { ShotProcess } from './ShotProcess.tsx';
import { findSelection, readTarget, type Selection, type Target } from './state.ts';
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
  const { latest: found, read, refresh, problem } = useLatest(loaded, url);
  // MV 按歌的段落分组，不按场。
  const latest = useMemo(() => ({ ...found, episode: bySection(found.episode) }), [found]);
  const { episode } = latest;
  const isMv = episode.work.kind === 'mv';
  const name = episodeLabel(episode.order, episode.title, episode.work.kind);
  useEnterWork(episode.work.id, episode.id);
  useTitle(`画布 · ${name}`);
  // 内容只在改过之后、和回到这个页面时重新读，在别处改过的也算；正在生成时，只跟着顶栏刷新进度。
  useKeepFresh(
    read,
    changesInEpisode(
      ...[episode.work.id, episode.id],
      ...(['works', 'episodes', 'shots', 'settings', 'choices', 'scripts', 'models'] as const),
    ),
    { loaded, afterWrites: true },
  );
  const progress = useProgress(episode.id, latest.progress);

  const [params, setParams] = useSearchParams();
  const target = readTarget(params);
  const selection = findSelection(latest, target);
  const select = useCallback(
    (next: Target, expand = false) => {
      const state: ViewState = { isExpanded: expand };
      void setParams(next ? { [next.kind]: next.id } : {}, { replace: true, state });
    },
    [setParams],
  );
  /**
   * 选中的镜头下面，制作过程有没有展开。从别的页面带着镜头过来时，直接展开。和选中的一起记在地址那一条
   * 里：有没保存的内容、问过之后留在这里时，两样都不变。
   */
  const { state } = useLocation() as { state: ViewState | null };
  const isExpanded = target?.kind === 'shot' && (state?.isExpanded ?? true);
  const selectedShotId = selection?.kind === 'shot' ? selection.shot.id : null;
  /** 画布上给制作过程留的位置，内容由右边一栏放进去，两边是同一份。 */
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  /** 预演正放到哪个镜头。只在画布上标出来，选中的和右边一栏都不变：那里有付费按钮。 */
  const playingShotId = usePlayingShot();

  /** 选中的镜头刚在别处删掉，而这里还有没保存的内容。 */
  const unsaved = useUnsavedShots();
  const goneShotId =
    target?.kind === 'shot' && !selection && unsaved.some(({ id }) => id === target.id)
      ? target.id
      : null;

  const quotes = useFillPrices(latest, progress);
  const [filling, setFilling] = useState<Filling>(null);
  const openFill = useCallback((scope: string) => setFilling(scope), []);
  const navigate = useNavigate();
  const open = useCallback((shotId: string) => void navigate(`/shots/${shotId}`), [navigate]);
  const { move, problem: moveProblem, blocked, clear } = useMove(latest);
  const [isPanelOpen, setPanelOpen] = useRemembered('canvas-panel', true);
  const showPanel = useCallback(() => flushSync(() => setPanelOpen(true)), [setPanelOpen]);
  /** 去右边的“和谁一起生成”拆开。那里有没保存的内容时，会请人先保存。 */
  const goSplit = (shotId: string) => {
    clear();
    showPanel();
    const to = `${canvasPath(episode.id, shotId)}#${SEGMENT_BOX}`;
    void navigate(to, { replace: true, state });
  };
  const isEmpty = episode.scenes.length === 0;
  return (
    <div className={classes('canvas-page', !isPanelOpen && 'wide')}>
      <h1 className="visually-hidden">画布：{name}</h1>
      <section className="canvas-stage" aria-label="画布">
        {isEmpty ? (
          <EmptyState
            icon={MapPin}
            action={
              <ButtonLink
                to={isMv ? cutPath(episode.id) : episodeShotsPath(episode.id)}
                variant="primary"
                icon={Clapperboard}
              >
                {isMv ? '去照歌切镜头' : '去新建场和镜头'}
              </ButtonLink>
            }
          >
            {isMv ? '还没有镜头。' : '这一集还没有场和镜头。'}
          </EmptyState>
        ) : (
          <Board
            canvas={latest}
            progress={progress}
            target={target}
            isExpanded={isExpanded}
            playingShotId={playingShotId}
            quotes={quotes}
            onSelect={select}
            onOpen={open}
            onMove={move}
            onFill={openFill}
            onSlot={setSlot}
            onAttend={showPanel}
          />
        )}
        <div className="canvas-notices">
          <RefreshProblem problem={problem} refresh={refresh} />
          <Problem text={moveProblem} />
          {blocked && <Blocked plan={blocked} selectedId={selectedShotId} onSplit={goSplit} />}
        </div>
        {!isPanelOpen && (
          <div className="canvas-reopen">
            <IconButton
              unlocked
              icon={PanelRightOpen}
              label="展开右边一栏"
              variant={undefined}
              onClick={() => setPanelOpen(true)}
            />
          </div>
        )}
      </section>
      <Side
        isOpen={isPanelOpen}
        canvas={latest}
        progress={progress}
        selection={selection}
        goneShotId={goneShotId}
        slot={isExpanded ? slot : null}
        quote={quotes.whole}
        onFill={openFill}
        onSelect={select}
        onAttend={(path) => void navigate(path, { replace: path.startsWith('/episodes/') })}
        onCollapseProcess={() => {
          select(target);
          // 焦点原来在里面，回到这个镜头上，接着按方向键就能走。
          const card = document.querySelector<HTMLElement>(`[data-shot="${selectedShotId}"]`);
          card?.focus({ preventScroll: true });
        }}
        onOpenChange={setPanelOpen}
      />
      <Drawer
        episodeId={episode.id}
        progress={progress}
        currentShotId={selectedShotId}
        onShotChange={(shotId) => select({ kind: 'shot', id: shotId })}
      />
      <FillDialogs
        episode={episode}
        filling={filling}
        onClose={() => setFilling(null)}
        onChanged={refresh}
      />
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
  const isLocked = useLocked(false);
  const confirm = useConfirm();
  const { run, problem } = useAction();
  const [blocked, setBlocked] = useState<BlockedPlan | null>(null);
  const move = async (shotId: string, to: number) => {
    if (isLocked) return;
    const scene = episode.scenes.find(({ shots }) => shots.some(({ id }) => id === shotId));
    const plan = scene && planMove(scene.shots, shotId, to);
    setBlocked(plan?.kind === 'blocked' ? plan : null);
    if (plan?.kind !== 'move') return;
    if (!(await confirm(plan.question))) return;
    await run('移动', async () => {
      await api('POST', `/api/shots/${shotId}/move`, { body: { after: plan.after } });
      notify(plan.done);
    });
  };
  return { move, problem, blocked, clear: () => setBlocked(null) };
}
/** 跟着地址一起记的，刷新之后还在。 */
interface ViewState {
  isExpanded: boolean;
}
type BlockedPlan = Extract<MovePlan, { kind: 'blocked' }>;

/** 合成一段的镜头不能隔开。写明怎么办，可以直接去拆开。 */
function Blocked({
  plan: { reason, together },
  selectedId,
  onSplit,
}: {
  plan: BlockedPlan;
  selectedId: string | null;
  onSplit: (shotId: string) => void;
}) {
  // 已经在其中一个上面，就不用换，写到一半的也不用问。
  const from = together.find(({ id }) => id === selectedId) ?? together[0];
  return (
    <Notice tone="error">
      <p>{reason}。</p>
      {from && (
        <div className="actions">
          <Button size="small" icon={Scissors} onClick={() => onSplit(from.id)}>
            去拆开{shotsLabel(together)}
          </Button>
        </div>
      )}
    </Notice>
  );
}

/** 打开了哪一处的报价框：整集，或者一场的编号。 */
type Filling = string | null;
const WHOLE = 'episode';

/**
 * 每一处各有一个报价框，一直放在页面里：没收到回答时关掉再打开，仍然记得那一份还没有弄清。
 * 打开之前什么都不读。
 */
function FillDialogs({
  episode,
  filling,
  onClose,
  onChanged,
}: {
  episode: EpisodeCanvas['episode'];
  filling: Filling;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const changed = useCallback(() => void onChanged(), [onChanged]);
  return (
    <>
      <BatchDialog
        open={filling === WHOLE}
        onClose={onClose}
        title={episode.work.kind === 'mv' ? '补齐整支' : '补齐整集'}
        scope={{ kind: 'episode', id: episode.id }}
        onChanged={changed}
      />
      {episode.scenes.map(({ id }, index) => (
        <BatchDialog
          key={id}
          open={filling === id}
          onClose={onClose}
          title={`补齐第 ${index + 1} 场`}
          scope={{ kind: 'scene', id }}
          onChanged={changed}
        />
      ))}
    </>
  );
}

/** 右边一栏：选中的镜头或定稿；都没有选时，写这一集做到哪里、下一步做什么。 */
function Side({
  isOpen,
  canvas,
  progress,
  selection,
  goneShotId,
  slot,
  onSelect,
  quote,
  onFill,
  onAttend,
  onCollapseProcess,
  onOpenChange,
}: {
  isOpen: boolean;
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  selection: Selection | null;
  /** 已经删掉、但还有没保存的内容的镜头，先留着给人抄下来。 */
  goneShotId: string | null;
  /** 画布上放制作过程的位置。没有展开时为 null。 */
  slot: HTMLElement | null;
  onSelect: (target: Target) => void;
  quote: FillQuote;
  onFill: (scope: string) => void;
  onAttend: (path: string) => void;
  onCollapseProcess: () => void;
  onOpenChange: (isOpen: boolean) => void;
}) {
  const { title, note } = useMemo(() => describe(canvas, selection), [canvas, selection]);
  const shotId = selection?.kind === 'shot' ? selection.shot.id : goneShotId;
  // 收起时只是看不见：画布上的制作过程还要用它的内容，写到一半的也不会丢。
  return (
    <section className="inspector canvas-side" aria-label={title} hidden={!isOpen}>
      <header className="canvas-side-header">
        <h2 className="cut">{title}</h2>
        <span className="muted cut">{note}</span>
        {shotId && (
          <Tooltip text="去分镜页，放大比较候选">
            <Link
              to={`/shots/${shotId}`}
              className="button quiet small icon-only"
              aria-label="去分镜页打开这个镜头"
            >
              <Maximize2 size={14} aria-hidden />
            </Link>
          </Tooltip>
        )}
        <IconButton
          unlocked
          icon={PanelRightClose}
          label="收起右边一栏"
          size="small"
          onClick={() => onOpenChange(false)}
        />
      </header>
      <div className="canvas-side-body">
        {goneShotId && (
          <Notice tone="warning" role="alert">
            <p>这个镜头刚在别处删掉了，写的存不上。要用的话先抄下来；改回原样或离开后就没有了。</p>
          </Notice>
        )}
        {shotId ? (
          <ShotSide
            shotId={shotId}
            landscape={canvas.aspectRatio === '16:9'}
            slot={slot}
            onCollapse={onCollapseProcess}
            onShow={() => onOpenChange(true)}
          />
        ) : selection?.kind === 'reference' ? (
          <ReferencePeek canvas={canvas} reference={selection.reference} onSelect={onSelect} />
        ) : (
          <Overview
            canvas={canvas}
            progress={progress}
            onSelect={onSelect}
            onAttend={onAttend}
            quote={quote}
            onFill={onFill}
          />
        )}
      </div>
    </section>
  );
}

/** 停在一个镜头上这么久才去读它。按住方向键走过的不用读。 */
const SETTLE_MS = 120;

function ShotSide({
  shotId,
  landscape,
  slot,
  onCollapse,
  onShow,
}: {
  shotId: string;
  landscape: boolean;
  slot: HTMLElement | null;
  onCollapse: () => void;
  /** 右边收起着的话，先展开。 */
  onShow: () => void;
}) {
  const [settled, setSettled] = useState(shotId);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(shotId), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shotId]);
  const [tab, setTab] = useState<ShotTab>('content');
  if (settled !== shotId) return <p className="loading">正在读取…</p>;
  return (
    <ShotProvider shotId={shotId} tab={tab} onTab={setTab}>
      <ShotTabs />
      {slot &&
        createPortal(
          <ShotProcess landscape={landscape} onShowPanel={onShow} onClose={onCollapse} />,
          slot,
        )}
    </ShotProvider>
  );
}

function describe({ episode }: EpisodeCanvas, selection: Selection | null) {
  if (!selection) {
    return { title: episodeLabel(episode.order, episode.title, episode.work.kind), note: '' };
  }
  if (selection.kind === 'reference') return { title: selection.reference.name, note: '' };
  const { size, durationMs, number } = selection.shot;
  const note = [size && SHOT_SIZE_LABELS[size], `${seconds(durationMs)} 秒`];
  return { title: `镜头 ${number}`, note: note.filter(Boolean).join(' · ') };
}
