import {
  IMAGE_PURPOSE_LABELS,
  mediaUrl,
  type SegmentReference,
  type ShotSize,
} from '@green-fruit/shared';
import { StepBack, StepForward } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { SelectButton } from '../SelectButton.tsx';
import { IconButton } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import type { NamedCandidate } from './Compare.tsx';
import { useJobs, useShot } from './ShotProvider.tsx';
import type { SyncPlayer } from './sync-player.ts';
import { VideoProblem } from './Tile.tsx';

/** 看画面的哪一处、放大几倍。x 和 y 是中间那一点，从左上角算起，0 到 1。 */
interface Spot {
  x: number;
  y: number;
  scale: number;
}
const WHOLE: Spot = { x: 0.5, y: 0.5, scale: 1 };
/** 人的脸多半在画面上半部分的中间。景别越远，脸越小，要放得越大。 */
const FACE_SCALES: Record<ShotSize, number> = {
  extreme_wide: 4,
  wide: 3.2,
  medium: 2.2,
  medium_close: 1.7,
  close: 1.2,
  extreme_close: 1,
};
const faceOf = (size: ShotSize | null) =>
  clampSpot({ x: 0.5, y: 0.33, scale: FACE_SCALES[size ?? 'medium'] });
const SCALE_MAX = 6;

function clampSpot({ x, y, scale }: Spot): Spot {
  const size = Math.min(SCALE_MAX, Math.max(1, scale));
  // 不能拖到画面外面去。
  const edge = 0.5 / size;
  const within = (value: number) => Math.min(1 - edge, Math.max(edge, value));
  return { x: within(x), y: within(y), scale: size };
}

/**
 * 放大对照：左边一张定稿，右边是正在看的候选的同一帧。几个候选一起拖、一起放大，看到的总是同一处；
 * 定稿的构图不一样，所以自己拖自己的。
 */
export function Zoom({
  references,
  imageId,
  candidates,
  player,
  frameRate,
  onClose,
}: {
  references: readonly SegmentReference[];
  /** 从哪张定稿点进来的。从候选点进来时为 null。 */
  imageId: string | null;
  candidates: readonly NamedCandidate[];
  player: SyncPlayer;
  frameRate: number;
  onClose: () => void;
}) {
  const { shot, refresh } = useShot();
  const jobs = useJobs();
  const images = references.flatMap(({ kind, characterName, name, images: own }) =>
    own.map(({ id, purpose }) => ({
      id,
      purpose,
      label: `${kind === 'look' ? characterName : name} · ${IMAGE_PURPOSE_LABELS[purpose]}`,
    })),
  );
  const [chosen, setChosen] = useState(imageId ?? images[0]?.id ?? null);
  const image = images.find(({ id }) => id === chosen);
  const [reference, setReference] = useState<Spot>(WHOLE);
  const [spot, setSpot] = useState<Spot>(() =>
    image?.purpose === 'face' ? faceOf(shot.size) : WHOLE,
  );
  useEffect(() => player.pause(), [player]);

  return (
    <Modal open onClose={onClose} title={`镜头 ${shot.number}：和定稿对照`} full>
      <div className="zoom-bar">
        <fieldset className="zoom-images" aria-label="对照哪张定稿">
          {images.map(({ id, purpose, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === chosen}
              aria-label={label}
              title={label}
              onClick={() => {
                setChosen(id);
                setReference(WHOLE);
                if (purpose === 'face' && spot.scale === 1) setSpot(faceOf(shot.size));
              }}
            >
              <img src={mediaUrl(id)} alt="" />
            </button>
          ))}
        </fieldset>
        {candidates.length > 0 && (
          <>
            <label className="zoom-scale">
              <span>候选放大</span>
              <input
                type="range"
                min={1}
                max={SCALE_MAX}
                step={0.1}
                value={spot.scale}
                aria-valuetext={`${spot.scale.toFixed(1)} 倍`}
                onChange={(event) =>
                  setSpot(clampSpot({ ...spot, scale: Number(event.target.value) }))
                }
              />
              <span className="muted">{spot.scale.toFixed(1)} 倍</span>
            </label>
            <div className="order-buttons">
              <IconButton
                unlocked
                icon={StepBack}
                size="small"
                label="后退一帧"
                onClick={() => player.step(-1, frameRate)}
              />
              <IconButton
                unlocked
                icon={StepForward}
                size="small"
                label="前进一帧"
                onClick={() => player.step(1, frameRate)}
              />
            </div>
          </>
        )}
        <span className="muted">拖动画面看别处，滚轮放大；用键盘时按方向键和 + −</span>
      </div>
      <div className="zoom-panes">
        <Pane
          label={image ? `定稿：${image.label}` : '还没有定稿'}
          title={image ? <strong>定稿 · {image.label}</strong> : <strong>还没有定稿</strong>}
          spot={reference}
          onSpot={setReference}
        >
          {image && <img src={mediaUrl(image.id)} alt={image.label} draggable={false} />}
        </Pane>
        {candidates.map((candidate) => (
          <Pane
            key={candidate.jobId}
            label={`候选 ${candidate.number}`}
            title={
              <>
                <strong>候选 {candidate.number}</strong>
                <SelectButton
                  url={`/api/segments/${shot.segment.id}/selection`}
                  jobId={candidate.jobId}
                  selection={jobs.selection}
                  name={`候选 ${candidate.number}`}
                  onChanged={refresh}
                />
              </>
            }
            spot={spot}
            onSpot={setSpot}
            over={<VideoProblem candidate={candidate} player={player} />}
          >
            <Frame player={player} jobId={candidate.jobId} />
          </Pane>
        ))}
      </div>
    </Modal>
  );
}

function Pane({
  label,
  title,
  spot,
  onSpot,
  over,
  children,
}: {
  label: string;
  title: ReactNode;
  spot: Spot;
  onSpot: (spot: Spot) => void;
  /** 盖在画面上、不跟着放大的说明。 */
  over?: ReactNode;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: Spot } | null>(null);
  const move = useCallback((next: Spot) => onSpot(clampSpot(next)), [onSpot]);
  const latest = useRef(spot);
  useEffect(() => {
    latest.current = spot;
  });
  // 用滚轮放大时，后面的对话框不能跟着滚。
  useEffect(() => {
    const element = box.current;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { scale } = latest.current;
      move({ ...latest.current, scale: scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12) });
    };
    element?.addEventListener('wheel', onWheel, { passive: false });
    return () => element?.removeEventListener('wheel', onWheel);
  }, [move]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, from: spot };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const { x, y, from } = drag.current;
    const { clientWidth, clientHeight } = event.currentTarget;
    move({
      ...from,
      x: from.x - (event.clientX - x) / (clientWidth * from.scale),
      y: from.y - (event.clientY - y) / (clientHeight * from.scale),
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = 0.08 / spot.scale;
    const next = {
      ArrowLeft: { ...spot, x: spot.x - step },
      ArrowRight: { ...spot, x: spot.x + step },
      ArrowUp: { ...spot, y: spot.y - step },
      ArrowDown: { ...spot, y: spot.y + step },
      '+': { ...spot, scale: spot.scale * 1.2 },
      '=': { ...spot, scale: spot.scale * 1.2 },
      '-': { ...spot, scale: spot.scale / 1.2 },
    }[event.key];
    if (!next) return;
    event.preventDefault();
    move(next);
  };
  const { x, y, scale } = spot;
  return (
    <section className="zoom-pane" aria-label={label}>
      <header>{title}</header>
      <div
        ref={box}
        className="zoom-view"
        role="application"
        aria-label={`${label}，方向键移动，加号减号放大缩小`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 要能用键盘移动和放大
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onKeyDown={onKeyDown}
      >
        <div
          className="zoom-picture"
          style={{
            transform: `translate(${(0.5 - x * scale) * 100}%, ${(0.5 - y * scale) * 100}%) scale(${scale})`,
          }}
        >
          {children}
        </div>
      </div>
      {over}
    </section>
  );
}

/** 把播放器里这个候选现在的一帧画下来。逐帧时跟着变。 */
function Frame({ player, jobId }: { player: SyncPlayer; jobId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const video = player.videoOf(jobId);
    if (!(video instanceof HTMLVideoElement)) return;
    let frame = 0;
    const draw = () => {
      const element = canvas.current;
      if (!element || video.videoWidth === 0) return;
      element.width = video.videoWidth;
      element.height = video.videoHeight;
      element.getContext('2d')?.drawImage(video, 0, 0);
    };
    // 跳过去之后，要等新的一帧真的显示出来。
    const follow = () => {
      frame = video.requestVideoFrameCallback(() => {
        draw();
        follow();
      });
    };
    draw();
    follow();
    return () => video.cancelVideoFrameCallback(frame);
  }, [player, jobId]);
  return <canvas ref={canvas} />;
}
