import {
  barAt,
  closest,
  msOfFrame,
  placeOfCut,
  type SongCut,
  type SongTiming,
  SPAN_MIN_MS,
  sectionsOf,
  snapPointsOf,
  type TimelineShot,
  toFrame,
} from '@green-fruit/shared';
import {
  AudioLines,
  Captions,
  Clapperboard,
  GripVertical,
  type LucideIcon,
  Mic,
  Rows3,
} from 'lucide-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Poster } from '../preview/Poster.tsx';
import type { PreviewPlayer } from '../preview/player.ts';
import { peaksOf } from '../shot/waveform.ts';
import { classes } from '../ui/classes.ts';
import { useLocked } from '../ui/locked.ts';
import type { CutRow } from './useCutting.ts';
import { precise, SIZE_NAMES } from './words.ts';

/** 离得这么近就吸过去。 */
const SNAP_PX = 8;
/** 一秒至少画这么宽，再窄就点不准。长的歌左右滚动。 */
const LEAST_PX_PER_S = 14;
/** 小节的编号之间至少隔这么远。 */
const BAR_LABEL_PX = 46;
/** 播放头走到离右边这么近时，往后翻。 */
const TURN_MARGIN_PX = 48;
/** 按住 Shift 一次挪半秒。 */
const FAR_MS = 500;
/** 波形一秒画几根。 */
const BARS_PER_S = 9;

/** 一支 MV 的时间线：段落和小节、人声、歌词、镜头上下对齐。拖两个镜头中间的线改切点。 */
export function CutTrack({
  song,
  timing,
  rows,
  pictures,
  aspectRatio,
  frameRate,
  zoom,
  selectedId,
  player,
  isPlaying,
  onSelect,
  onDrag,
  onMove,
}: {
  song: NonNullable<SongCut['song']>;
  timing: SongTiming;
  rows: readonly CutRow[];
  /** 每个镜头现在看到什么，按编号。刚拆出来的还没有。 */
  pictures: ReadonlyMap<string, TimelineShot['picture']>;
  aspectRatio: '16:9' | '9:16';
  frameRate: number;
  /** 放大几倍。 */
  zoom: number;
  selectedId: string | null;
  player: PreviewPlayer | null;
  isPlaying: boolean;
  onSelect: (id: string) => void;
  /** 正拖着，还没有放开。null 是不拖了，回到原来的地方。 */
  onDrag: (index: number, startMs: number | null) => void;
  /** 挪好了。soft 是按着方向键，还会接着挪。 */
  onMove: (index: number, startMs: number, soft?: boolean) => void;
}) {
  const { durationMs } = song;
  const scroller = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!scroller.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const scale = Math.max(width / durationMs, LEAST_PX_PER_S / 1000) * zoom;
  const place = ({ startMs, endMs }: { startMs: number; endMs: number }): CSSProperties => ({
    left: startMs * scale,
    width: Math.max(0, (endMs - startMs) * scale),
  });

  // 竖线每一帧都动，直接改位置，不重画整条。
  useEffect(
    () =>
      player?.onTick((ms) => {
        const at = ms * scale;
        if (head.current) head.current.style.transform = `translateX(${at.toFixed(1)}px)`;
        const view = scroller.current;
        if (!view || !player.getState().isPlaying) return;
        const isHidden =
          at < view.scrollLeft || at > view.scrollLeft + view.clientWidth - TURN_MARGIN_PX;
        if (isHidden) view.scrollLeft = Math.max(0, at - TURN_MARGIN_PX);
      }),
    [player, scale],
  );
  // 选中的要看得见，正放着的时候不抢。
  const selected = rows.find(({ id }) => id === selectedId);
  const [from, to] = [selected?.startMs, selected?.endMs];
  useEffect(() => {
    const view = scroller.current;
    if (!view || from === undefined || to === undefined || isPlaying) return;
    const [left, right] = [from * scale, to * scale];
    if (left < view.scrollLeft) view.scrollLeft = Math.max(0, left - TURN_MARGIN_PX);
    else if (right > view.scrollLeft + view.clientWidth) {
      view.scrollLeft = right - view.clientWidth + TURN_MARGIN_PX;
    }
  }, [from, to, scale, isPlaying]);

  const seek = (event: PointerEvent, isDragging: boolean) => {
    const left = track.current?.getBoundingClientRect().left ?? 0;
    player?.seek((event.clientX - left) / scale, { isDragging });
  };
  const index = rows.findIndex(({ id }) => id === selectedId);
  return (
    <section className="cut-track" aria-label="照歌切的时间线">
      <div className="cut-names" aria-hidden="true">
        <span />
        <Name icon={Rows3}>段落</Name>
        <Name icon={AudioLines}>{song.vocalsId ? '人声' : '歌'}</Name>
        <Name icon={Captions}>歌词</Name>
        <Name icon={Clapperboard}>镜头</Name>
      </div>
      <div ref={scroller} className="cut-scroller">
        <div ref={track} className="cut-lanes" style={{ width: durationMs * scale }}>
          {/* 点上面几行，从那里听。键盘用播放按钮和镜头，不用另外停在这里。 */}
          <div
            className="cut-seek"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              seek(event, true);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) seek(event, true);
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) seek(event, false);
            }}
            onPointerCancel={(event) => seek(event, false)}
          >
            <Song {...{ song, timing, scale, place }} />
          </div>
          <Bars downbeats={timing.downbeats} scale={scale} />
          <ol className="cut-shots" aria-label="镜头">
            {rows.map((row, at) => (
              <Cell
                key={row.id}
                row={row}
                picture={pictures.get(row.id)}
                aspectRatio={aspectRatio}
                isSelected={row.id === selectedId}
                isStop={row.id === selectedId || (index === -1 && at === 0)}
                style={place(row)}
                onSelect={onSelect}
                onStep={(by) => {
                  const next = rows[at + by];
                  if (!next) return;
                  onSelect(next.id);
                  track.current?.querySelector<HTMLElement>(`[data-cut="${next.id}"]`)?.focus();
                }}
              />
            ))}
          </ol>
          {rows.slice(1).map((row, at) => (
            <Line
              key={row.id}
              index={at + 1}
              rows={rows}
              timing={timing}
              scale={scale}
              frameRate={frameRate}
              // 选中的镜头两头的线，用 Tab 就能走到；别的点一下。
              isStop={index === at || index === at + 1}
              isNear={index === at || index === at + 1}
              onDrag={onDrag}
              onMove={onMove}
            />
          ))}
          <div ref={head} className="cut-head" />
        </div>
      </div>
    </section>
  );
}

const Name = ({ icon: Icon, children }: { icon: LucideIcon; children: string }) => (
  <span>
    <Icon size={14} aria-hidden />
    {children}
  </span>
);

/** 歌里的几行，只跟着歌和宽度变，挪切点时不重画。 */
const Song = memo(
  function Song({
    song,
    timing,
    scale,
    place,
  }: {
    song: NonNullable<SongCut['song']>;
    timing: SongTiming;
    scale: number;
    place: (span: { startMs: number; endMs: number }) => CSSProperties;
  }) {
    const every = Math.max(1, Math.ceil(BAR_LABEL_PX / (barMs(timing.downbeats) * scale)));
    return (
      <>
        <div className="cut-bars-row">
          {timing.downbeats.map(
            (atMs, index) =>
              index % every === 0 && (
                <span key={atMs} style={{ left: atMs * scale }}>
                  {index + 1}
                </span>
              ),
          )}
        </div>
        <div className="cut-sections">
          {sectionsOf(timing).map((section) => (
            <span
              key={section.startMs}
              className="cut"
              data-kind={section.label}
              style={place(section)}
            >
              {section.label}
            </span>
          ))}
        </div>
        <Wave
          mediaId={song.vocalsId ?? song.mediaId}
          bars={Math.min(2400, Math.round((song.durationMs / 1000) * BARS_PER_S))}
        />
        <div className="cut-lyrics">
          {timing.lines.map((line) => (
            <span key={line.startMs} style={place(line)} title={line.text}>
              <span>{line.text}</span>
            </span>
          ))}
        </div>
      </>
    );
  },
  (before, after) =>
    before.song.mediaId === after.song.mediaId &&
    before.song.vocalsId === after.song.vocalsId &&
    before.timing === after.timing &&
    before.scale === after.scale,
);
const barMs = (downbeats: readonly number[]) =>
  Math.max(
    200,
    ((downbeats.at(-1) ?? 0) - (downbeats[0] ?? 0)) / Math.max(1, downbeats.length - 1),
  );

/** 小节线从上到下穿过每一行。 */
const Bars = memo(function Bars({
  downbeats,
  scale,
}: {
  downbeats: readonly number[];
  scale: number;
}) {
  return (
    <div className="cut-grid" aria-hidden="true">
      {downbeats.map((atMs) => (
        <i key={atMs} style={{ left: atMs * scale }} />
      ))}
    </div>
  );
});

/** 声音的大小。画成一条路径，几千根也不慢。 */
function Wave({ mediaId, bars }: { mediaId: string; bars: number }) {
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    let gone = false;
    setPeaks(null);
    peaksOf(mediaId, bars).then(
      (found) => !gone && setPeaks(found),
      // 画不出来不影响切。
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [mediaId, bars]);
  const path = useMemo(
    () =>
      (peaks ?? [])
        .map((peak, index) => {
          const half = Math.max(0.7, peak * 19);
          return `M${index * 3 + 1.5} ${(20 - half).toFixed(1)}V${(20 + half).toFixed(1)}`;
        })
        .join(''),
    [peaks],
  );
  return (
    <svg
      className="cut-wave"
      viewBox={`0 0 ${bars * 3} 40`}
      preserveAspectRatio="none"
      data-ready={peaks !== null}
      aria-hidden="true"
    >
      <path d={path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Cell({
  row,
  picture,
  aspectRatio,
  isSelected,
  isStop,
  style,
  onSelect,
  onStep,
}: {
  row: CutRow;
  picture: TimelineShot['picture'] | undefined;
  aspectRatio: '16:9' | '9:16';
  isSelected: boolean;
  isStop: boolean;
  style: CSSProperties;
  onSelect: (id: string) => void;
  onStep: (by: 1 | -1) => void;
}) {
  const name = row.number === null ? '新的' : String(row.number);
  const size = row.size ? SIZE_NAMES[row.size] : '';
  const seconds = ((row.endMs - row.startMs) / 1000).toFixed(1);
  const width = Number(style.width);
  return (
    <li style={style}>
      <button
        type="button"
        className={classes('cut-cell', isSelected && 'selected', width < 62 && 'narrow')}
        aria-pressed={isSelected}
        tabIndex={isStop ? 0 : -1}
        data-cut={row.id}
        title={row.action || undefined}
        onClick={() => onSelect(row.id)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          onStep(event.key === 'ArrowLeft' ? -1 : 1);
        }}
      >
        <span className={classes('cut-picture', (!picture || picture.kind === 'blank') && 'blank')}>
          {picture && picture.kind !== 'blank' && (
            <Poster picture={picture} aspectRatio={aspectRatio} width={Math.round(width)} />
          )}
        </span>
        <span className="cut-note">
          <b>
            <span className="visually-hidden">镜头 </span>
            {name}
          </b>
          <span className="cut-size">{size}</span>
          {row.singerId && (
            <span className="cut-mic">
              <Mic size={13} aria-hidden />
              <span className="visually-hidden">在唱</span>
            </span>
          )}
          <span className="cut-length">{seconds} 秒</span>
        </span>
      </button>
    </li>
  );
}

/** 两个镜头中间的线。拖，或者选中之后用键盘一次一帧；按着 Alt 不吸。 */
function Line({
  index,
  rows,
  timing,
  scale,
  frameRate,
  isStop,
  isNear,
  onDrag,
  onMove,
}: {
  /** 它后面那个镜头是第几个。 */
  index: number;
  rows: readonly CutRow[];
  timing: SongTiming;
  scale: number;
  frameRate: number;
  isStop: boolean;
  isNear: boolean;
  onDrag: (index: number, startMs: number | null) => void;
  onMove: (index: number, startMs: number, soft?: boolean) => void;
}) {
  const isLocked = useLocked(false);
  const [isHeld, setHeld] = useState(false);
  /** 拖到了哪里，没有动过时为 null：只是点一下的不算挪。 */
  const held = useRef<{ fromX: number; fromMs: number; toMs: number | null } | null>(null);
  const points = useMemo(() => snapPointsOf(timing), [timing]);
  const [before, after] = [rows[index - 1], rows[index]];
  if (!before || !after) return null;
  const min = before.startMs + SPAN_MIN_MS;
  const max = after.endMs - SPAN_MIN_MS;
  const inside = (ms: number) => Math.round(Math.min(max, Math.max(min, ms)));
  const { startMs } = after;
  const where = describePlace(startMs, timing);
  const snapped = (ms: number) => {
    const point = closest(points, ms, SNAP_PX / scale);
    return point !== undefined && point >= min && point <= max ? point : ms;
  };
  const end = (event: PointerEvent<HTMLElement>, isKept: boolean) => {
    const now = held.current;
    held.current = null;
    setHeld(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (isKept && now && now.toMs !== null && now.toMs !== now.fromMs) onMove(index, now.toMs);
    else onDrag(index, null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && held.current) {
      held.current = null;
      setHeld(false);
      onDrag(index, null);
      return;
    }
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    const toPoint = { PageUp: -1, PageDown: 1 }[event.key];
    if (isLocked || (by === undefined && toPoint === undefined)) return;
    event.preventDefault();
    event.stopPropagation();
    const next = toPoint
      ? toPoint < 0
        ? points.findLast((one) => one < startMs - 1)
        : points.find((one) => one > startMs + 1)
      : event.shiftKey
        ? startMs + (by ?? 0) * FAR_MS
        : nextFrame(startMs, by ?? 0, frameRate);
    if (next !== undefined && inside(next) !== startMs) onMove(index, inside(next), true);
  };
  const nameOf = ({ number }: CutRow) => (number === null ? '新镜头' : `镜头 ${number}`);
  return (
    <div
      className={classes('cut-line', isNear && 'near', isHeld && 'held')}
      data-place={where.kind}
      style={{ left: startMs * scale }}
      role="slider"
      aria-label={`${nameOf(before)}和${nameOf(after)}中间的切点`}
      aria-orientation="horizontal"
      aria-valuemin={min / 1000}
      aria-valuemax={max / 1000}
      aria-valuenow={startMs / 1000}
      aria-valuetext={`${precise(startMs)}，${where.text}`}
      aria-disabled={isLocked || undefined}
      tabIndex={isStop ? 0 : -1}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0 || isLocked) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { fromX: event.clientX, fromMs: startMs, toMs: null };
        setHeld(true);
      }}
      onPointerMove={(event) => {
        const now = held.current;
        if (!now) return;
        const moved = event.clientX - now.fromX;
        // 手抖一下不算拖。
        if (now.toMs === null && Math.abs(moved) < 3) return;
        const wanted = now.fromMs + moved / scale;
        const toMs = inside(event.altKey ? toFrame(wanted, frameRate) : snapped(wanted));
        now.toMs = toMs;
        onDrag(index, toMs);
      }}
      onPointerUp={(event) => end(event, true)}
      onPointerCancel={(event) => end(event, false)}
    >
      <span className="cut-grip">
        <GripVertical size={12} aria-hidden />
      </span>
      {/* 拖着、用键盘挪的时候，写明在几秒、落在哪里。 */}
      <span className="cut-at">
        {precise(startMs)}
        <small>{where.text}</small>
      </span>
    </div>
  );
}

/** 往前或往后一帧。现在不在整帧上的，先到最近的一帧。 */
function nextFrame(ms: number, by: number, frameRate: number): number {
  const frame = (ms * frameRate) / 1000;
  const next = by > 0 ? Math.floor(frame + 0.05) + 1 : Math.ceil(frame - 0.05) - 1;
  return msOfFrame(next, frameRate);
}

function describePlace(atMs: number, timing: SongTiming) {
  const place = placeOfCut(atMs, timing);
  const bar = barAt(timing.downbeats, atMs + 45);
  const text =
    place.kind === 'bar'
      ? `第 ${bar} 小节的开头`
      : place.kind === 'letter'
        ? `在“${place.letter}”字中间`
        : '不在小节线上';
  return { kind: place.kind, text };
}
