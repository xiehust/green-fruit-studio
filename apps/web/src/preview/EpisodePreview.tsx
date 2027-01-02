import {
  type EpisodeTimeline,
  type FinalPlan,
  TIMELINE_STATE_LABELS,
  TIMELINE_STATES,
  type TimelineShot,
} from '@green-fruit/shared';
import {
  Captions,
  CaptionsOff,
  ChevronDown,
  Clapperboard,
  type LucideIcon,
  Maximize,
  Maximize2,
  Minimize,
  Pause,
  Play,
  Repeat,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { usePlace } from '../shell/place.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { LockedContext } from '../ui/locked.ts';
import { Slider } from '../ui/Slider.tsx';
import { changesInEpisode } from '../useKeepFresh.ts';
import { busiest } from '../usePolling.ts';
import { useAttachedPreview, useFullPreview } from './FullPreview.tsx';
import { Overlays } from './overlays.ts';
import type { PreviewPlayer, PreviewState, ShotPlace } from './player.ts';
import { setPreferences, usePreferences } from './preferences.ts';
import { TimelineTrack } from './TimelineTrack.tsx';
import { useImmersive } from './useImmersive.ts';
import { usePreviewPlayer } from './usePreviewPlayer.ts';
import { clock, describeSource, PREVIEW_NOTE, STATE_TONES } from './words.ts';
import './preview.css';

interface Props {
  episodeId: string;
  /** 页面选中的镜头。变了就移到它的开头。 */
  currentShotId: string | null;
  /**
   * 人在预演里选了另一个镜头。自己放过去的不算：页面跟着换的话，手边的付费按钮会变成另一个镜头的。
   * 要知道正在放哪个，用 usePlayingShot。
   */
  onShotChange: (shotId: string) => void;
  /**
   * strip 是窄条，drawer 是画布下面的抽屉，多了场和台词。full 占满窗口，只由 useFullPreview 打开。final 是成片页中间
   * 那一块，画面尽量大。cut 是“照歌切”那一页上面的画面，下面的时间条由那一页自己画。
   */
  variant: 'strip' | 'drawer' | 'full' | 'final' | 'cut';
  /** 已经读到的内容，由页面自己更新。不写就由这里读。 */
  timeline?: EpisodeTimeline | undefined;
  /** 播放按钮那一行右边的。只有 cut 用。 */
  beside?: ReactNode | undefined;
  /** 换掉左上角的“整集预演”，例如放标签页。 */
  heading?: ReactNode | undefined;
  /** 有的话，右上角有“收起”，占满窗口时是“关闭”。 */
  onCollapse?: (() => void) | undefined;
  /** 一开始停在整集里的哪个时间，比 currentShotId 优先。 */
  startMs?: number | undefined;
  /** 放到哪里了，每一帧都会说。 */
  onPosition?: ((place: ShotPlace) => void) | undefined;
  /**
   * 照成片的计划放：导出来是什么样，这里就是什么样。内容用它里面的，不另外读。不写就是平常的预演，没有音乐，
   * 字幕由看的人自己开关。
   */
  plan?: FinalPlan | undefined;
  /** 主人自己正在改的内容，变了就马上换上，正在放也一样。别处改的仍然等人点。 */
  revision?: string | undefined;
  /** 播放器建好了，页面可以用它移到要看的地方。 */
  onPlayer?: ((player: PreviewPlayer | null) => void) | undefined;
}

/**
 * 整集预演：按先后连着放一集。不花钱。放在换镜头时不会重建的地方，否则一换镜头就停了。
 */
export function EpisodePreview(props: Props) {
  const { plan, timeline, ...rest } = props;
  const given = plan?.timeline ?? timeline;
  // 预演只看不改，作品归档之后照样能用。
  return (
    <LockedContext value={false}>
      {given ? (
        <Loaded key={props.episodeId} latest={given} {...props} />
      ) : (
        <LivePreview {...rest} />
      )}
    </LockedContext>
  );
}

function LivePreview(props: Omit<Props, 'plan' | 'timeline'>) {
  const { episodeId, variant, heading, onCollapse } = props;
  const isFull = variant === 'full';
  const { workId } = usePlace();
  const { data, failed, retry } = useBackground<EpisodeTimeline>(
    `/api/episodes/${encodeURIComponent(episodeId)}/timeline`,
    changesInEpisode(workId, episodeId, 'works', 'settings', 'shots', 'jobs', 'choices', 'final'),
    ({ shots }) => busiest(shots),
  );
  if (data && data.shots.length > 0) return <Loaded key={episodeId} latest={data} {...props} />;
  return (
    <section className={classes('preview', `preview-${variant}`)} aria-label="整集预演">
      <Header heading={heading} onCollapse={onCollapse} isFull={isFull} />
      {failed && <NotLoaded what="这一集" onRetry={retry} />}
      {!data && !failed && <p className="loading">正在读取…</p>}
      {data && <EmptyState icon={Clapperboard}>还没有镜头。</EmptyState>}
    </section>
  );
}

function Header({
  heading,
  onCollapse,
  isFull,
  children,
}: Pick<Props, 'heading' | 'onCollapse'> & { isFull: boolean; children?: ReactNode }) {
  const isMv = usePlace().summary?.work.kind === 'mv';
  return (
    <header className="preview-header">
      {heading ?? <h2>{isMv ? '整支预演' : '整集预演'}</h2>}
      {children}
      {onCollapse && (
        <Button
          size="small"
          variant="quiet"
          className="preview-collapse"
          icon={isFull ? X : ChevronDown}
          onClick={onCollapse}
        >
          {isFull ? '关闭' : '收起'}
        </Button>
      )}
    </header>
  );
}

function Loaded({
  latest,
  currentShotId,
  onShotChange,
  variant,
  heading,
  onCollapse,
  startMs,
  onPosition,
  plan,
  revision,
  onPlayer,
  beside,
}: Props & { latest: EpisodeTimeline }) {
  const isFull = variant === 'full';
  const { host, player, state, shown, update, isMoved } = usePreviewPlayer(latest, {
    shotId: currentShotId,
    ms: startMs,
    plays: isFull,
    revision,
    isExact: plan !== undefined,
  });
  // 字幕、音乐和渐变要和正在放的画面用同一份，不然别处一改时长就错开。
  const held = useRef(plan);
  if (plan?.timeline === shown) held.current = plan;
  const shownPlan = plan && held.current;
  const isStopped = useStopWhenMoved(player, state.isPlaying, plan !== undefined && isMoved);
  const music = (shownPlan ? shownPlan.music : shown.song) ?? null;
  useEffect(() => player?.setMusic(music), [player, music]);
  const tellPlayer = useRef(onPlayer);
  tellPlayer.current = onPlayer;
  useEffect(() => tellPlayer.current?.(player), [player]);
  const tellPosition = useRef(onPosition);
  tellPosition.current = onPosition;
  useEffect(
    () =>
      player?.onTick(() => {
        const { place } = player;
        if (place) tellPosition.current?.(place);
      }),
    [player],
  );
  const openFull = useFullPreview();
  useAttachedPreview(shown.episodeId, isFull ? null : player);
  // 打开时内容还没读到，对话框没有按钮可以放焦点。读到之后放到播放按钮上，快捷键马上能用。
  const section = useRef<HTMLElement>(null);
  const focusPlay = useCallback(
    () => section.current?.querySelector<HTMLElement>('.preview-play')?.focus(),
    [],
  );
  useEffect(() => {
    if (isFull) focusPlay();
  }, [isFull, focusPlay]);
  const { isImmersive, isIdle, toggle: toggleImmersive } = useImmersive(state.isPlaying);
  const { shots, scenes } = shown;
  const shot = shots[state.shotIndex];
  const choose = useSelection({ player, shots, currentShotId, onShotChange });

  const step = (by: 1 | -1) => {
    player?.step(by);
    choose();
  };
  const seek = (ms: number, isDragging: boolean) => {
    player?.seek(ms, { isDragging });
    // 拖动途中不换，放开时才算选了。
    if (!isDragging) choose();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target as Element;
    if (event.key === ' ') {
      // 焦点在按钮上时，空格是按下那个按钮。
      if (target.closest('button, a')) return;
      player?.toggle();
    } else if (target.closest('.slider')) return;
    else if (event.key === 'ArrowLeft') step(-1);
    else if (event.key === 'ArrowRight') step(1);
    else if (event.key === 'Home') seek(0, false);
    else if (event.key === 'End') seek(shots.at(-1)?.startMs ?? 0, false);
    else if (isFull && event.key.toLowerCase() === 'f') toggleImmersive();
    else return;
    event.preventDefault();
  };

  const controls = (
    <Controls
      player={player}
      state={state}
      sceneId={shot?.sceneId ?? null}
      sceneCount={scenes.length}
      durationMs={shown.durationMs}
      hasOwnCaptions={plan !== undefined}
      onStep={step}
      full={
        isFull
          ? {
              label: isImmersive ? '退出全屏（F）' : '占满屏幕（F）',
              icon: isImmersive ? Minimize : Maximize,
              onClick: toggleImmersive,
            }
          : {
              label: '全屏看',
              icon: Maximize2,
              onClick: () =>
                openFull({ episodeId: shown.episodeId, startMs: player?.position ?? 0, plan }),
            }
      }
    />
  );
  const source = shot && (
    <p className="preview-source">
      <strong>镜头 {shot.number}</strong>
      {describeSource(shot, {
        isReplaced: state.replacedShots.includes(shot.shotId),
        hasSong: shown.hasSong === true,
        isMv: shown.followsSong === true,
      }).map(({ text, tone }) => (
        <Badge key={text} tone={tone}>
          {text}
        </Badge>
      ))}
      {!isFull && currentShotId && shot.shotId !== currentShotId && (
        <Button
          size="small"
          onClick={() => {
            choose();
            focusPlay();
          }}
        >
          去这个镜头
        </Button>
      )}
    </p>
  );
  const stage = (
    <Stage
      timeline={shown}
      state={state}
      shot={shot}
      host={host}
      player={player}
      plan={shownPlan}
    />
  );
  const messages = (
    <Messages
      player={player}
      state={state}
      shots={shots}
      update={update}
      isStopped={isStopped}
      onDone={focusPlay}
    />
  );
  const track = (
    <>
      {messages}
      <TimelineTrack
        timeline={shown}
        states={new Map(latest.shots.map((one) => [one.shotId, one.state]))}
        player={player}
        shotIndex={state.shotIndex}
        currentShotId={isFull ? null : currentShotId}
        isPlaying={state.isPlaying}
        detail={DETAILS[variant]}
        onSeek={seek}
        // 平常的预演里只放歌，不画，没有多的地方。
        music={shownPlan ? music : null}
      />
    </>
  );
  const isTall = shown.aspectRatio === '9:16';
  const isStrip = variant === 'strip';
  if (isFull) {
    return (
      <section
        className={classes(
          'preview',
          'preview-full',
          isImmersive && 'is-immersive',
          isIdle && 'is-idle',
        )}
        ref={section}
        aria-label="整集预演"
        // 点了空白处，焦点还在里面，快捷键照样能用。
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <Header heading={<h2>{shown.label}</h2>} onCollapse={onCollapse} isFull>
          {source}
          {shot && (
            <ButtonLink to={`/shots/${shot.shotId}`} size="small" icon={Clapperboard}>
              打开镜头 {shot.number}
            </ButtonLink>
          )}
        </Header>
        <div className="preview-area">{stage}</div>
        <footer className="preview-footer">
          {track}
          {controls}
          <div className="preview-footnotes">
            <span className="preview-note">{PREVIEW_NOTE}</span>
            <Legend />
          </div>
        </footer>
      </section>
    );
  }
  if (variant === 'cut') {
    return (
      <section
        ref={section}
        className="preview preview-final preview-cut"
        aria-label="整支预演"
        onKeyDown={onKeyDown}
      >
        <div className="preview-area">
          <div className={classes('preview-cut-frame', isTall ? 'tall' : 'wide')}>
            {stage}
            {source}
          </div>
        </div>
        <footer className="preview-footer">
          <div className="preview-cut-bar">
            {controls}
            {beside}
          </div>
          {messages}
        </footer>
      </section>
    );
  }
  if (variant === 'final') {
    return (
      <section
        ref={section}
        className="preview preview-final"
        aria-label="成片预览"
        onKeyDown={onKeyDown}
      >
        <div className="preview-area">{stage}</div>
        <footer className="preview-footer">
          {controls}
          {track}
          {source}
        </footer>
      </section>
    );
  }
  return (
    <section
      ref={section}
      className={classes('preview', `preview-${variant}`)}
      aria-label="整集预演"
      onKeyDown={onKeyDown}
    >
      {isStrip && stage}
      <Header heading={heading} onCollapse={onCollapse} isFull={false}>
        {isStrip ? controls : <span className="preview-note cut">{PREVIEW_NOTE}</span>}
        {isStrip && source}
        <Legend />
      </Header>
      {isStrip ? (
        <div className="preview-main">{track}</div>
      ) : (
        <div className="preview-body">
          {stage}
          {controls}
          <div className="preview-main">
            {track}
            {source}
          </div>
        </div>
      )}
    </section>
  );
}

/** 时间条上写多少。cut 的时间条由那一页自己画。 */
const DETAILS = {
  strip: 'shots',
  drawer: 'lines',
  full: 'plain',
  final: 'lines',
  cut: 'plain',
} as const;

/** 成片页里，正在放的时候别处改了时长就停下，停着时会自动换上新的。返回是不是这样停下的。 */
function useStopWhenMoved(player: PreviewPlayer | null, isPlaying: boolean, isMoved: boolean) {
  const [isStopped, setStopped] = useState(false);
  useEffect(() => {
    if (isPlaying) setStopped(false);
  }, [isPlaying]);
  useEffect(() => {
    if (!player || !isMoved) return;
    player.pause();
    setStopped(true);
  }, [player, isMoved]);
  return isStopped;
}

/**
 * 和页面选中的镜头对上：页面换了镜头，就移到它的开头；人在预演里选了，就告诉页面。返回的函数在人选了
 * 之后调用，把播放头所在的镜头告诉页面。
 */
function useSelection({
  player,
  shots,
  currentShotId,
  onShotChange,
}: Pick<Props, 'currentShotId' | 'onShotChange'> & {
  player: PreviewPlayer | null;
  shots: readonly TimelineShot[];
}) {
  /** 最后一次让页面去的镜头。页面换过去要一会儿，途中又选了别的，不能只看页面现在在哪个。 */
  const asked = useRef(currentShotId);
  /** 让页面去过的，以及什么时候。 */
  const recent = useRef(new Map<string, number>());
  /** 页面选中的镜头刚建好，清单里还没有。 */
  const missing = useRef<string | null>(null);

  const moveTo = (id: string) => {
    const index = shots.findIndex(({ shotId }) => shotId === id);
    missing.current = index === -1 ? id : null;
    // 已经在这个镜头里就不动，正在放的接着放。
    if (index !== -1 && index !== player?.getState().shotIndex) player?.seekToShot(index);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在页面换了镜头时才移动
  useEffect(() => {
    if (!player || !currentShotId) return;
    const sentAt = recent.current.get(currentShotId) ?? Number.NEGATIVE_INFINITY;
    recent.current.delete(currentShotId);
    // 是我们刚才让它去的，只是晚到。之后又选了别的话，不能退回来。
    if (performance.now() - sentAt < ECHO_MS) return;
    asked.current = currentShotId;
    moveTo(currentShotId);
  }, [player, currentShotId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 清单变了才再找一次
  useEffect(() => {
    if (missing.current && missing.current === currentShotId) moveTo(missing.current);
  }, [shots]);

  return () => {
    const now = player && shots[player.getState().shotIndex]?.shotId;
    // 上次没去成的，例如选了留下，再选时照样要去。
    if (!now || (now === currentShotId && now === asked.current)) return;
    asked.current = now;
    recent.current.set(now, performance.now());
    onShotChange(now);
  };
}
const ECHO_MS = 3000;

function Stage({
  timeline: { aspectRatio, shots },
  state,
  shot,
  host,
  player,
  plan,
}: {
  timeline: EpisodeTimeline;
  state: PreviewState;
  shot: TimelineShot | undefined;
  host: React.RefObject<HTMLDivElement | null>;
  player: PreviewPlayer | null;
  plan: FinalPlan | undefined;
}) {
  const { hasCaptions } = usePreferences();
  // 可能是前一个镜头的，说到这里还没有说完。
  const line = shots.flatMap(({ lines }) => lines).find(({ lineId }) => lineId === state.lineId);
  const isFailed = shot && state.failedShots.includes(shot.shotId);
  return (
    <div className={classes('preview-stage', aspectRatio === '9:16' ? 'tall' : 'wide')}>
      <div ref={host} className="preview-slots" />
      {plan && <FinalOverlays player={player} plan={plan} isPlaying={state.isPlaying} />}
      {isFailed && <p className="preview-stage-note">这个镜头的视频没有读到</p>}
      {state.isWaiting && <p className="preview-stage-note">正在读取…</p>}
      {!plan && hasCaptions && line && <p className="preview-caption">{line.text}</p>}
    </div>
  );
}

/** 成片页里盖在画面上的字幕、“AI 生成”和渐变。 */
function FinalOverlays({
  player,
  plan,
  isPlaying,
}: {
  player: PreviewPlayer | null;
  plan: FinalPlan;
  isPlaying: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [overlays] = useState(() => new Overlays());
  useEffect(() => host.current?.replaceChildren(overlays.root), [overlays]);
  useEffect(() => overlays.setPlan(plan), [overlays, plan]);
  useEffect(
    () => player?.onTick((ms) => overlays.move(ms, isPlaying)),
    [player, overlays, isPlaying],
  );
  return <div ref={host} />;
}

function Controls({
  player,
  state: { isPlaying, loopSceneId },
  sceneId,
  sceneCount,
  durationMs,
  hasOwnCaptions,
  onStep,
  full,
}: {
  player: PreviewPlayer | null;
  state: PreviewState;
  sceneId: string | null;
  sceneCount: number;
  durationMs: number;
  /** 字幕由成片的设置决定，这里不能开关。 */
  hasOwnCaptions: boolean;
  onStep: (by: 1 | -1) => void;
  /** 最后那个按钮：打开全屏，或者占满屏幕。 */
  full: { label: string; icon: LucideIcon; onClick: () => void };
}) {
  const time = useRef<HTMLElement>(null);
  useEffect(
    () =>
      player?.onTick((ms) => {
        const text = clock(ms);
        if (time.current && time.current.textContent !== text) time.current.textContent = text;
      }),
    [player],
  );
  const { volume, isMuted, hasCaptions } = usePreferences();
  const isSilent = isMuted || volume === 0;
  return (
    <div className="preview-controls">
      <div className="preview-transport">
        <IconButton icon={SkipBack} label="上一个镜头" onClick={() => onStep(-1)} />
        <button
          type="button"
          className="preview-play"
          aria-label={isPlaying ? '暂停' : '播放'}
          onClick={() => player?.toggle()}
        >
          {isPlaying ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
        </button>
        <IconButton icon={SkipForward} label="下一个镜头" onClick={() => onStep(1)} />
      </div>
      <span className="preview-time">
        <b ref={time}>0:00</b> / {clock(durationMs)}
      </span>
      <div className="preview-options">
        {!hasOwnCaptions && (
          <IconButton
            icon={hasCaptions ? Captions : CaptionsOff}
            label="字幕"
            size="small"
            aria-pressed={hasCaptions}
            onClick={() => setPreferences({ hasCaptions: !hasCaptions })}
          />
        )}
        {sceneCount > 0 && (
          <IconButton
            icon={Repeat}
            label="循环这一场"
            size="small"
            aria-pressed={loopSceneId !== null}
            onClick={() => player?.setLoop(loopSceneId === null ? sceneId : null)}
          />
        )}
        <IconButton
          icon={isSilent ? VolumeX : Volume2}
          label="静音"
          size="small"
          aria-pressed={isSilent}
          onClick={() =>
            setPreferences(isSilent ? { isMuted: false, volume: volume || 1 } : { isMuted: true })
          }
        />
        <Slider
          label="音量"
          className="preview-volume"
          value={isMuted ? 0 : volume}
          onChange={(next) => setPreferences({ volume: next, isMuted: false })}
        />
        <IconButton icon={full.icon} label={full.label} size="small" onClick={full.onClick} />
      </div>
    </div>
  );
}

/** 不打断播放、但要让人知道的事。 */
function Messages({
  player,
  state: { failedShots, silentLines, isMusicLost },
  shots,
  update,
  isStopped,
  onDone,
}: {
  player: PreviewPlayer | null;
  state: PreviewState;
  shots: readonly TimelineShot[];
  update: { numbers: number[]; apply: () => void } | null;
  /** 别处改了时长，已经停下、换上了新的。 */
  isStopped: boolean;
  /** 点过之后按钮就没了，焦点要放到别处，不然快捷键收不到。 */
  onDone: () => void;
}) {
  const numbersOf = (test: (shot: TimelineShot) => boolean) =>
    shots
      .filter(test)
      .map(({ number }) => number)
      .join('、');
  const failed = numbersOf(({ shotId }) => failedShots.includes(shotId));
  const silent = numbersOf(({ lines }) => lines.some(({ lineId }) => silentLines.includes(lineId)));
  if (!failed && !silent && !isMusicLost && !update && !isStopped) return null;
  return (
    <div className="preview-messages" role="status">
      {isStopped && <p>别处刚改了时长，先停下来，已经换上新的了。再点播放就接着放。</p>}
      {update && (
        <p>
          {update.numbers.length > 0
            ? `镜头 ${update.numbers.join('、')} 有更新，现在放的还是原来的。`
            : '内容有改动，现在放的还是原来的。'}
          <Button
            size="small"
            onClick={() => {
              update.apply();
              onDone();
            }}
          >
            换上新的
          </Button>
        </p>
      )}
      {(failed || silent || isMusicLost) && (
        <p>
          {failed && `镜头 ${failed} 的视频没有读到，会跳过。`}
          {silent && `镜头 ${silent} 的配音没有读到，先没有声音。`}
          {isMusicLost && '音乐没有读到，先没有音乐。'}
          <Button
            size="small"
            icon={RotateCw}
            onClick={() => {
              player?.retry();
              onDone();
            }}
          >
            再读一次
          </Button>
        </p>
      )}
    </div>
  );
}

function Legend() {
  return (
    <ul className="preview-legend" aria-label="颜色的意思">
      {TIMELINE_STATES.map((state) => (
        <li key={state}>
          <span className={classes('preview-dot', STATE_TONES[state])} aria-hidden="true" />
          {TIMELINE_STATE_LABELS[state]}
        </li>
      ))}
    </ul>
  );
}
