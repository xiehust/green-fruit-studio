import {
  cameraMarks,
  cameraOf,
  decodeTrack,
  FPS,
  type Orbit,
  orbitCamera,
  type Track,
} from '@green-fruit/previz';
import { type AspectRatio, PREVIZ_SIZES, type Previz } from '@green-fruit/shared';
import { Pause, Play, Repeat, StepBack, StepForward } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { LockedContext } from '../ui/locked.ts';
import { Select } from '../ui/Select.tsx';
import { Slider } from '../ui/Slider.tsx';
import { Drawing } from './drawing.ts';
import { VIEWPOINTS, type Viewpoint } from './viewpoints.ts';
import './previz.css';

/** 停下来多久之后画成和导出的一样细。拖的时候一直在变，先不画。 */
const SETTLE_MS = 140;
/** 转着看时，拖一个像素转多少度。 */
const TURN = 0.45;

interface Props {
  previz: Pick<Previz, 'id' | 'number' | 'trackId' | 'durationMs' | 'beats'>;
  aspectRatio: AspectRatio;
  /** 白模里的几个镜头各从什么时候开始。只有一个时不标。 */
  shots?: readonly { startMs: number; label: string }[];
  /** 打开时先停在这里，例如正在看的那个镜头开始的地方。 */
  startMs?: number;
  /** 现在放到第几毫秒，用来标出这时候在做什么。 */
  onTime?: (ms: number) => void;
}

/**
 * 放一份白模：播放、拖时间、一帧一帧看，从镜头里看，或者自己转着看。画的和发给视频模型的那段视频是同一份程序，停下来
 * 时一个点都不差。
 */
export function PrevizPlayer(props: Props) {
  // 只看不改，作品归档之后照样能用。
  return (
    <LockedContext value={false}>
      <Player {...props} />
    </LockedContext>
  );
}

function Player({ previz, aspectRatio, shots = [], startMs = 0, onTime }: Props) {
  const { trackId } = previz;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState<{ trackId: string; track: Track; drawing: Drawing } | null>(
    null,
  );
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState(frameAt(startMs));
  const [isPlaying, setPlaying] = useState(false);
  const [isLooping, setLooping] = useState(false);
  const [viewpoint, setViewpoint] = useState<Viewpoint>('camera');
  const [orbit, setOrbit] = useState<Orbit | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 变化表示要重新读取
  useEffect(() => {
    const controller = new AbortController();
    let drawing: Drawing | undefined;
    setProblem('');
    const open = async () => {
      const response = await fetch(`/api/media/${trackId}`, { signal: controller.signal });
      if (!response.ok) throw new Error('读不到');
      const bytes = await response.arrayBuffer();
      if (controller.signal.aborted || !canvas.current) return;
      const track = decodeTrack(new Uint8Array(bytes));
      drawing = new Drawing(canvas.current, bytes, setProblem);
      setLoaded({ trackId, track, drawing });
      setFrame((now) => Math.min(now, track.frames - 1));
    };
    open().catch(() => {
      if (!controller.signal.aborted) setProblem('没有读到白模，请重试');
    });
    return () => {
      controller.abort();
      drawing?.close();
      setLoaded(null);
    };
  }, [trackId, attempt]);

  const frames = loaded?.track.frames ?? Math.round((previz.durationMs / 1000) * FPS);
  const last = Math.max(0, frames - 1);

  // 按时间算到第几帧，画不过来时跳过去，不会越放越慢。
  const start = useRef(0);
  useEffect(() => {
    if (!isPlaying) return;
    let request = 0;
    const from = performance.now();
    const first = start.current;
    const tick = (now: number) => {
      const next = first + Math.floor(((now - from) / 1000) * FPS);
      if (next > last && !isLooping) {
        setFrame(last);
        setPlaying(false);
        return;
      }
      setFrame(next % (last + 1));
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [isPlaying, isLooping, last]);

  useEffect(() => {
    if (!loaded) return;
    const { track, drawing } = loaded;
    const own = orbit && {
      camera: orbitCamera(track, orbit),
      extras: cameraMarks(track, frame),
    };
    const wanted = {
      frame,
      view: own ?? undefined,
      size: PREVIZ_SIZES[own ? '16:9' : aspectRatio],
    };
    drawing.draw({ ...wanted, fine: false });
    if (isPlaying) return;
    const timer = setTimeout(() => drawing.draw({ ...wanted, fine: true }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [loaded, frame, orbit, isPlaying, aspectRatio]);
  useEffect(() => onTime?.((frame / FPS) * 1000), [frame, onTime]);

  // 换到同一段的另一个镜头时，也跟过去。
  const from = useRef(startMs);
  useEffect(() => {
    if (from.current === startMs) return;
    from.current = startMs;
    setPlaying(false);
    setFrame(frameAt(startMs));
  }, [startMs]);

  const go = (next: number) => {
    setPlaying(false);
    setFrame(Math.min(last, Math.max(0, next)));
  };
  const toggle = () => {
    // 放完了再按，从头放。
    start.current = frame >= last ? 0 : frame;
    setPlaying(!isPlaying);
  };
  const choose = (next: Viewpoint) => {
    setViewpoint(next);
    setOrbit(VIEWPOINTS[next].orbit);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const step = event.shiftKey ? 10 : 1;
    if (event.key === ' ') toggle();
    else if (event.key === 'ArrowLeft') go(frame - step);
    else if (event.key === 'ArrowRight') go(frame + step);
    else return;
    event.preventDefault();
  };
  const dragging = useRef<{ x: number; y: number; orbit: Orbit } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!orbit) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = { x: event.clientX, y: event.clientY, orbit };
  };
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const from = dragging.current;
    if (!from) return;
    setOrbit({
      ...from.orbit,
      angle: from.orbit.angle - (event.clientX - from.x) * TURN,
      tilt: Math.min(88, Math.max(1, from.orbit.tilt + (event.clientY - from.y) * TURN)),
    });
  };
  const seconds = frame / FPS;
  const beat = previz.beats.find(
    ({ startMs, endMs }) => seconds * 1000 >= startMs && seconds * 1000 < endMs,
  );
  const { width, height } = PREVIZ_SIZES[orbit ? '16:9' : aspectRatio];
  const shot = shots.length > 1 && shots.findLast((one) => frameAt(one.startMs) <= frame);
  const where = loaded && describePlace(loaded.track, frame);
  return (
    <section className="previz" aria-label={`白模第 ${previz.number} 版`}>
      <canvas
        ref={canvas}
        role="img"
        tabIndex={0}
        aria-label={`白模的画面，第 ${seconds.toFixed(1)} 秒${beat ? `：${beat.text}` : ''}`}
        className={orbit ? 'previz-canvas turning' : 'previz-canvas'}
        style={{ aspectRatio: `${width} / ${height}` }}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          dragging.current = null;
        }}
        onPointerCancel={() => {
          dragging.current = null;
        }}
      />
      <div className="previz-time">
        <Slider
          label="白模放到哪里"
          value={frame}
          max={last}
          step={1}
          onChange={go}
          format={(value) => `${(value / FPS).toFixed(1)} 秒`}
        />
        {/* 从哪里切到下一个镜头。 */}
        <div className="previz-cuts" aria-hidden>
          {shots.slice(1).map((one) => (
            <i key={one.startMs} style={{ left: `${(frameAt(one.startMs) / last) * 100}%` }} />
          ))}
        </div>
      </div>
      <div className="previz-row">
        <IconButton
          icon={StepBack}
          size="small"
          label="白模后退一帧"
          onClick={() => go(frame - 1)}
        />
        <Button size="small" icon={isPlaying ? Pause : Play} onClick={toggle} disabled={!loaded}>
          {isPlaying ? '暂停白模' : '播放白模'}
        </Button>
        <IconButton
          icon={StepForward}
          size="small"
          label="白模前进一帧"
          onClick={() => go(frame + 1)}
        />
        <IconButton
          icon={Repeat}
          size="small"
          label="白模循环"
          aria-pressed={isLooping}
          className="toggle"
          onClick={() => {
            start.current = frame;
            setLooping(!isLooping);
          }}
        />
        <span className="previz-clock">
          {seconds.toFixed(2)} / {(frames / FPS).toFixed(1)} 秒{shot && `，${shot.label}`}
        </span>
        <Select
          label="从哪里看"
          hideLabel
          className="previz-view"
          value={viewpoint}
          options={Object.entries(VIEWPOINTS).map(([value, { label }]) => ({
            value: value as Viewpoint,
            label,
          }))}
          onChange={choose}
        />
      </div>
      {orbit ? (
        <>
          <Turning orbit={orbit} setOrbit={setOrbit} />
          <p className="hint">也可以在画面上拖着转。蓝色的盒子是镜头，小点是它走过的路。{where}</p>
        </>
      ) : (
        <p className="hint">{where}</p>
      )}
      <Problem text={problem}>
        <Button size="small" onClick={() => setAttempt((now) => now + 1)}>
          重试
        </Button>
      </Problem>
    </section>
  );
}

const frameAt = (ms: number) => Math.round((ms / 1000) * FPS);

/** 不用鼠标也能转着看：三条都能用键盘调。 */
function Turning({ orbit, setOrbit }: { orbit: Orbit; setOrbit: (orbit: Orbit) => void }) {
  const angle = ((orbit.angle % 360) + 360) % 360;
  const rows = [
    {
      name: '转到哪边',
      value: angle,
      max: 355,
      step: 5,
      format: (value: number) => `${Math.round(value)} 度`,
      change: (value: number) => ({ ...orbit, angle: value }),
    },
    {
      name: '从多高看',
      value: orbit.tilt,
      max: 88,
      step: 4,
      format: (value: number) => `${Math.round(value)} 度`,
      change: (value: number) => ({ ...orbit, tilt: Math.max(1, value) }),
    },
    {
      name: '看得远近',
      value: orbit.zoom,
      max: 4,
      step: 0.1,
      format: (value: number) => `${value.toFixed(1)} 倍`,
      change: (value: number) => ({ ...orbit, zoom: Math.max(0.5, value) }),
    },
  ];
  return (
    <div className="previz-turning">
      {rows.map(({ name, change, ...row }) => (
        <div key={name}>
          <span aria-hidden>{name}</span>
          <Slider label={name} {...row} onChange={(value) => setOrbit(change(value))} />
          <span className="previz-clock" aria-hidden>
            {row.format(row.value)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 这时候机位在哪里，写成话。 */
function describePlace(track: Track, frame: number): string {
  const { at, look, view } = cameraOf(track, frame);
  const far = Math.hypot(at[0] - look[0], at[1] - look[1], at[2] - look[2]);
  const lens = Math.round(18 / Math.tan((view * Math.PI) / 360));
  return `这时镜头离地 ${at[1].toFixed(1)} 米，离主体 ${far.toFixed(1)} 米，焦距 ${lens} 毫米。`;
}
