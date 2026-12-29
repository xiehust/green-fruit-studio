import {
  type EpisodeTimeline,
  TIMELINE_STATE_LABELS,
  TIMELINE_STATES,
  type TimelineShot,
} from '@green-fruit/shared';
import {
  Captions,
  CaptionsOff,
  ChevronDown,
  Clapperboard,
  Pause,
  Play,
  Repeat,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import { useOneSound } from '../one-sound.ts';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Slider } from '../ui/Slider.tsx';
import { busiest } from '../usePolling.ts';
import type { PreviewPlayer, PreviewState } from './player.ts';
import { setPreferences, usePreferences } from './preferences.ts';
import { TimelineTrack } from './TimelineTrack.tsx';
import { usePreviewPlayer } from './usePreviewPlayer.ts';
import { clock, describeSource, PREVIEW_NOTE, STATE_TONES } from './words.ts';
import './preview.css';

/** 播放时自己走到的，还是人点的。页面上有没保存的内容时，可以只跟着人点的走。 */
export type ShotChangeBy = 'playing' | 'person';

interface Props {
  episodeId: string;
  /** 页面选中的镜头。变了就移到它的开头。 */
  currentShotId: string | null;
  /** 放到了、或者人点了另一个镜头。 */
  onShotChange: (shotId: string, by: ShotChangeBy) => void;
  /** strip 是窄条，drawer 是画布下面的抽屉，多了场和台词。 */
  variant: 'strip' | 'drawer';
  /** 换掉左上角的“整集预演”，例如放标签页。 */
  heading?: ReactNode | undefined;
  /** 有的话，右上角有“收起”。 */
  onCollapse?: (() => void) | undefined;
}

/**
 * 整集预演：按先后连着放一集。不花钱。放在换镜头时不会重建的地方，否则一换镜头就停了。
 */
export function EpisodePreview(props: Props) {
  const { episodeId, variant, heading, onCollapse } = props;
  const { data, failed, retry } = useBackground<EpisodeTimeline>(
    `/api/episodes/${encodeURIComponent(episodeId)}/timeline`,
    ({ shots }) => busiest(shots),
  );
  if (data && data.shots.length > 0) return <Loaded key={episodeId} latest={data} {...props} />;
  return (
    <section className={classes('preview', variant)} aria-label="整集预演">
      <Header heading={heading} onCollapse={onCollapse} />
      {failed && <NotLoaded what="这一集" onRetry={retry} />}
      {!data && !failed && <p className="loading">正在读取…</p>}
      {data && <EmptyState icon={Clapperboard}>这一集还没有镜头。</EmptyState>}
    </section>
  );
}

function Header({
  heading,
  onCollapse,
  children,
}: Pick<Props, 'heading' | 'onCollapse'> & { children?: ReactNode }) {
  return (
    <header className="preview-header">
      {heading ?? <h2>整集预演</h2>}
      {children}
      {onCollapse && (
        <Button size="small" variant="quiet" icon={ChevronDown} onClick={onCollapse}>
          收起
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
}: Props & { latest: EpisodeTimeline }) {
  const { host, player, state, shown, update } = usePreviewPlayer(latest, currentShotId);
  useOneSound(state.isPlaying, () => player?.pause());
  const { shots, scenes } = shown;
  const shot = shots[state.shotIndex];
  const isDragging = useRef(false);
  const byPerson = useFollow({ player, shots, state, currentShotId, onShotChange, isDragging });

  const step = (by: 1 | -1) => byPerson(() => player?.step(by));
  const seek = (ms: number, dragging: boolean) => {
    isDragging.current = dragging;
    byPerson(() => player?.seek(ms, { isDragging: dragging }));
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
      onStep={step}
    />
  );
  const source = shot && (
    <p className="preview-source">
      <strong>镜头 {shot.number}</strong>
      {describeSource(shot).map(({ text, tone }) => (
        <Badge key={text} tone={tone}>
          {text}
        </Badge>
      ))}
    </p>
  );
  const stage = <Stage timeline={shown} state={state} shot={shot} host={host} />;
  const track = (
    <>
      <Messages player={player} state={state} shots={shots} update={update} />
      <TimelineTrack
        timeline={shown}
        states={new Map(latest.shots.map((one) => [one.shotId, one.state]))}
        player={player}
        shotIndex={state.shotIndex}
        isPlaying={state.isPlaying}
        detail={variant === 'drawer' ? 'lines' : 'shots'}
        onSeek={seek}
      />
    </>
  );
  const isStrip = variant === 'strip';
  return (
    <section className={classes('preview', variant)} aria-label="整集预演" onKeyDown={onKeyDown}>
      {isStrip && stage}
      <Header heading={heading} onCollapse={onCollapse}>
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

/**
 * 和页面选中的镜头互相跟着走。页面跟得慢时，它送回来的可能是我们刚报过的上一个镜头，这时不能退回去。
 */
function useFollow({
  player,
  shots,
  state,
  currentShotId,
  onShotChange,
  isDragging,
}: Pick<Props, 'currentShotId' | 'onShotChange'> & {
  player: PreviewPlayer | null;
  shots: readonly TimelineShot[];
  state: PreviewState;
  isDragging: { current: boolean };
}) {
  const latest = useRef({ shots, onShotChange });
  latest.current = { shots, onShotChange };
  const by = useRef<ShotChangeBy>('playing');
  /** 播放器现在在哪个镜头，已经告诉页面了。一开始就在页面选中的那个，或者第一个。 */
  const told = useRef<string | null>(null);
  /** 最后一次让页面去哪个镜头，或者页面自己去了哪个。不能看页面现在在哪个：它换过去要一会儿。 */
  const asked = useRef(currentShotId);
  /** 刚报过的，以及什么时候。 */
  const recent = useRef(new Map<string, number>());

  const missing = useRef<string | null>(null);
  const moveTo = (id: string) => {
    const index = shots.findIndex(({ shotId }) => shotId === id);
    missing.current = index === -1 ? id : null;
    if (index === -1) return;
    told.current = id;
    player?.seekToShot(index);
  };

  const report = () => {
    const now = player && latest.current.shots[player.getState().shotIndex]?.shotId;
    if (!now || isDragging.current) return;
    // 自己放到这里时页面没有跟着换，所以人再点它，仍然要告诉页面。
    if (told.current === now && by.current === 'playing') return;
    const isFirst = told.current === null;
    told.current = now;
    if (isFirst || asked.current === now) return;
    asked.current = now;
    recent.current.set(now, performance.now());
    latest.current.onShotChange(now, by.current);
  };
  // 自己放过去的晚一点再说：页面要重画，和换镜头挤在一起会让画面顿一下。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 放到了另一个镜头时才要告诉页面
  useEffect(() => {
    if (told.current === null || !state.isPlaying) return report();
    const timer = setTimeout(report, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [player, state.shotIndex, state.isPlaying, shots]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在页面换了镜头时才移动
  useEffect(() => {
    if (!player || !currentShotId) return;
    const sentAt = recent.current.get(currentShotId) ?? Number.NEGATIVE_INFINITY;
    recent.current.delete(currentShotId);
    // 是我们刚才让它去的，只是晚到。之后又去了别处的话，不能退回来。
    if (performance.now() - sentAt < ECHO_MS) return;
    asked.current = currentShotId;
    if (told.current === currentShotId) return;
    moveTo(currentShotId);
  }, [player, currentShotId]);
  // 页面选中的镜头刚建好，清单里还没有：等清单里有了再过去。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 清单变了才再找一次
  useEffect(() => {
    if (missing.current && missing.current === currentShotId) moveTo(missing.current);
  }, [shots]);

  /** 人做的操作，换到的镜头写明是人点的。拖动途中先不告诉页面，放开时才说。 */
  return (action: () => void) => {
    by.current = 'person';
    action();
    report();
    by.current = 'playing';
  };
}
const ECHO_MS = 3000;
const SETTLE_MS = 250;

function Stage({
  timeline: { aspectRatio },
  state,
  shot,
  host,
}: {
  timeline: EpisodeTimeline;
  state: PreviewState;
  shot: TimelineShot | undefined;
  host: React.RefObject<HTMLDivElement | null>;
}) {
  const { hasCaptions } = usePreferences();
  const line = shot?.lines.find(({ lineId }) => lineId === state.lineId);
  const isFailed = shot && state.failedShots.includes(shot.shotId);
  return (
    <div className={classes('preview-stage', aspectRatio === '9:16' ? 'tall' : 'wide')}>
      <div ref={host} className="preview-slots" />
      {isFailed && <p className="preview-stage-note">这个镜头的视频没有读到</p>}
      {state.isWaiting && <p className="preview-stage-note">正在读取…</p>}
      {hasCaptions && line && <p className="preview-caption">{line.text}</p>}
    </div>
  );
}

function Controls({
  player,
  state: { isPlaying, loopSceneId },
  sceneId,
  sceneCount,
  durationMs,
  onStep,
}: {
  player: PreviewPlayer | null;
  state: PreviewState;
  sceneId: string | null;
  sceneCount: number;
  durationMs: number;
  onStep: (by: 1 | -1) => void;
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
        <IconButton
          icon={hasCaptions ? Captions : CaptionsOff}
          label="字幕"
          size="small"
          aria-pressed={hasCaptions}
          onClick={() => setPreferences({ hasCaptions: !hasCaptions })}
        />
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
      </div>
    </div>
  );
}

/** 不打断播放、但要让人知道的事。 */
function Messages({
  player,
  state: { failedShots, silentLines },
  shots,
  update,
}: {
  player: PreviewPlayer | null;
  state: PreviewState;
  shots: readonly TimelineShot[];
  update: { numbers: number[]; apply: () => void } | null;
}) {
  const numbersOf = (test: (shot: TimelineShot) => boolean) =>
    shots
      .filter(test)
      .map(({ number }) => number)
      .join('、');
  const failed = numbersOf(({ shotId }) => failedShots.includes(shotId));
  const silent = numbersOf(({ lines }) => lines.some(({ lineId }) => silentLines.includes(lineId)));
  if (!failed && !silent && !update) return null;
  return (
    <div className="preview-messages" role="status">
      {update && (
        <p>
          {update.numbers.length > 0
            ? `镜头 ${update.numbers.join('、')} 有更新，现在放的还是原来的。`
            : '这一集有改动，现在放的还是原来的。'}
          <Button size="small" onClick={update.apply}>
            换上新的
          </Button>
        </p>
      )}
      {(failed || silent) && (
        <p>
          {failed && `镜头 ${failed} 的视频没有读到，会跳过。`}
          {silent && `镜头 ${silent} 的配音没有读到，先没有声音。`}
          <Button size="small" icon={RotateCw} onClick={() => player?.retry()}>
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
