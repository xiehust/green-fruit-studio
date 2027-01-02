import {
  type AspectRatio,
  type EpisodeTimeline,
  type FinalMusic,
  isQuiet,
  SHOT_SIZE_LABELS,
  TIMELINE_STATE_LABELS,
  type TimelineShot,
  type TimelineState,
} from '@green-fruit/shared';
import { VolumeX } from 'lucide-react';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { classes } from '../ui/classes.ts';
import { Poster } from './Poster.tsx';
import type { PreviewPlayer } from './player.ts';
import { clock, STATE_TONES, shotName } from './words.ts';

/** 每秒至少这么宽。镜头多时一屏放不下，左右滚动，不会挤得看不清。 */
const MIN_PX_PER_SECOND = 12;
/** 播放时，竖线离右边这么近就往后翻。 */
const TURN_MARGIN_PX = 48;

/**
 * 时间条：每个镜头一格，宽度按时长，下面一条颜色写明做到哪一步。点哪里就从哪里看，也可以拖。
 * 键盘的左右键由外面处理，整条只占一个 Tab。
 */
export function TimelineTrack({
  timeline,
  states,
  player,
  shotIndex,
  currentShotId,
  isPlaying,
  detail,
  onSeek,
  music,
}: {
  timeline: EpisodeTimeline;
  /** 最新的进度，可能比正在放的清单新。 */
  states: ReadonlyMap<string, TimelineState>;
  player: PreviewPlayer | null;
  /** 播放头在第几个。 */
  shotIndex: number;
  /** 页面选中的。和播放头所在的可以不是同一个，样子也不同。 */
  currentShotId: string | null;
  isPlaying: boolean;
  /** plain 只有颜色和场，全屏时用；shots 是镜头的画面；lines 还有场和台词。 */
  detail: 'plain' | 'shots' | 'lines';
  onSeek: (ms: number, isDragging: boolean) => void;
  /** 背景音乐放到哪里，在最下面画一条。 */
  music: FinalMusic | null;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { durationMs, shots, scenes } = timeline;
  const least = detail === 'plain' ? 0 : MIN_PX_PER_SECOND / 1000;
  const scale = Math.max(width / durationMs, least);
  const place = ({ startMs, endMs }: { startMs: number; endMs: number }) => ({
    left: startMs * scale,
    width: (endMs - startMs) * scale,
  });

  // 竖线每一帧都动，直接改位置，不重画整条。
  useEffect(
    () =>
      player?.onTick((ms) => {
        const at = ms * scale;
        if (head.current) head.current.style.transform = `translateX(${at.toFixed(1)}px)`;
        track.current?.setAttribute('aria-valuenow', String(Math.floor(ms / 1000)));
        const view = scroller.current;
        if (!view || !player.getState().isPlaying) return;
        const isHidden =
          at < view.scrollLeft || at > view.scrollLeft + view.clientWidth - TURN_MARGIN_PX;
        if (isHidden) view.scrollLeft = Math.max(0, at - TURN_MARGIN_PX);
      }),
    [player, scale],
  );
  // 停着换镜头时，把那一格滚到看得见的地方。
  useEffect(() => {
    const view = scroller.current;
    const shot = shots[shotIndex];
    if (!view || !shot || isPlaying) return;
    const [left, right] = [shot.startMs * scale, shot.endMs * scale];
    if (left < view.scrollLeft) view.scrollLeft = left;
    else if (right > view.scrollLeft + view.clientWidth) view.scrollLeft = right - view.clientWidth;
  }, [shots, shotIndex, scale, isPlaying]);

  const seekTo = (event: PointerEvent, isDragging: boolean) => {
    const left = track.current?.getBoundingClientRect().left ?? 0;
    onSeek((event.clientX - left) / scale, isDragging);
  };
  const shot = shots[shotIndex];
  return (
    <div
      className="timeline"
      data-detail={detail}
      data-music={music !== null || undefined}
      ref={scroller}
    >
      <div
        ref={track}
        className="timeline-track"
        role="slider"
        tabIndex={0}
        aria-label="时间条"
        aria-valuemin={0}
        aria-valuemax={Math.floor(durationMs / 1000)}
        aria-valuenow={0}
        aria-valuetext={
          shot &&
          `${shotName(shot)}，${clock(shot.startMs)} 开始，${TIMELINE_STATE_LABELS[states.get(shot.shotId) ?? shot.state]}`
        }
        style={{ width: durationMs * scale }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          seekTo(event, true);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event, true);
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event, false);
        }}
        // 拖到一半被系统打断，也要当作放开了，不然一直停着。
        onPointerCancel={(event) => seekTo(event, false)}
      >
        {detail !== 'shots' &&
          scenes.map(({ sceneId, location, ...span }) => (
            <span key={sceneId} className="timeline-scene cut" style={place(span)}>
              {clock(span.startMs)} {location}
            </span>
          ))}
        {shots.map((one, index) => (
          <Cell
            key={one.shotId}
            shot={one}
            state={states.get(one.shotId) ?? one.state}
            isSelected={one.shotId === currentShotId}
            isAtHead={index === shotIndex}
            detail={detail}
            bedPasses={timeline.bedPasses}
            hasSong={timeline.hasSong === true}
            aspectRatio={timeline.aspectRatio}
            style={place(one)}
          />
        ))}
        {music && <div className="timeline-music" style={place(music)} title="音乐" />}
        <div ref={head} className="timeline-head" />
      </div>
    </div>
  );
}

function Cell({
  shot,
  state,
  isSelected,
  isAtHead,
  detail,
  bedPasses,
  hasSong,
  aspectRatio,
  style,
}: {
  shot: TimelineShot;
  state: TimelineState;
  isSelected: boolean;
  isAtHead: boolean;
  detail: 'plain' | 'shots' | 'lines';
  bedPasses: EpisodeTimeline['bedPasses'];
  /** 主声是歌，镜头自己没有声音也不会安静下来。 */
  hasSong: boolean;
  aspectRatio: AspectRatio;
  style: { left: number; width: number };
}) {
  const isBlank = shot.picture.kind === 'blank';
  /** 放到这里会突然安静下来，要一眼看得到。 */
  const quiet = detail === 'lines' && !hasSong && isQuiet(shot, bedPasses);
  return (
    <div
      className="timeline-cell"
      data-selected={isSelected || undefined}
      data-head={isAtHead || undefined}
      style={style}
      title={`${shotName(shot)}：${TIMELINE_STATE_LABELS[state]}${quiet ? '，没有声音' : ''}`}
    >
      {detail !== 'plain' && (
        <div className={classes('timeline-picture', isBlank && 'blank')}>
          {!isBlank && (
            <Poster
              picture={shot.picture}
              aspectRatio={aspectRatio}
              width={Math.round(style.width)}
            />
          )}
          <b>{shot.number}</b>
          {quiet && <VolumeX className="timeline-quiet" size={18} aria-hidden />}
          {shot.picture.kind !== 'video' && shot.size && (
            <span className="cut">{SHOT_SIZE_LABELS[shot.size]}</span>
          )}
        </div>
      )}
      <div className={classes('timeline-bar', STATE_TONES[state])} />
      {detail === 'lines' && shot.lines.length > 0 && (
        <div className="timeline-lines cut">{shot.lines.map(({ text }) => text).join(' ')}</div>
      )}
    </div>
  );
}
