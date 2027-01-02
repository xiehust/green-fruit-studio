import { COLORS, cameraSpot, type StageNotes, standingIn } from '@green-fruit/previz';
import type { AspectRatio, StageContent, StagePerson, StageShot } from '@green-fruit/shared';
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useRef,
  useState,
} from 'react';
import { classes } from '../ui/classes.ts';
import { useLocked } from '../ui/locked.ts';
import { describeAngle, describeFacing } from './form.ts';
import {
  axisOf,
  type Bounds,
  boundsOf,
  CAMERA_BEYOND,
  cameraAt,
  dragTo,
  facingTo,
  insideOf,
  moveIn,
  placeAt,
  round,
  type Spot,
  viewOf,
} from './top-view.ts';

/** 图的宽和高之比，和 stage.css 里的一样。 */
const RATIO = 1.2;
/** 转身的箭头离人的中间多少像素。不按米算，两个人面对面时才不会叠在一起。 */
const ARROW = 22;
/** 方向键一次走多远，按着 Shift 时走得多。 */
const STEP = 0.1;
const BIG_STEP = 0.5;
const STEPS: Record<string, Spot> = {
  ArrowLeft: { x: -1, z: 0 },
  ArrowRight: { x: 1, z: 0 },
  ArrowUp: { x: 0, z: -1 },
  ArrowDown: { x: 0, z: 1 },
};

export const colorOf = (color: StagePerson['color']) =>
  `#${COLORS[color].hex.toString(16).padStart(6, '0')}`;

/**
 * 从上面看的舞台：拖人、拖箭头转身、拖机位。人站的地方全场共用；在这个镜头里另外站的，只动这个镜头的。
 */
export function TopView({
  content,
  shot,
  cast,
  aspectRatio,
  numberOf,
  nameOf,
  review,
  onPerson,
  onShot,
  onSelect,
}: {
  content: StageContent;
  /** 正在看的镜头。 */
  shot: StageShot;
  /** 它的出场。不在里面的人照样能摆，只是标出来：站位图上没有他。 */
  cast: readonly string[];
  aspectRatio: AspectRatio;
  numberOf: (shotId: string) => number;
  nameOf: (characterId: string) => string;
  /** 谁在谁左边，哪个镜头里反了。 */
  review: StageNotes;
  onPerson: (person: StagePerson) => void;
  onShot: (shot: StageShot) => void;
  onSelect: (shotId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** 拖的时候图不能跟着缩放，手底下的才不会跑掉。 */
  const [held, setHeld] = useState<Bounds | null>(null);
  const bounds = held ?? boundsOf(content.people, shot, RATIO);
  const standing = standingIn(content.people, shot);
  const flipped = new Set(review.flips.flatMap((one) => (one.byCamera ? one.flipped : [])));
  const axis = axisOf(content.people, shot, cast, review, bounds);
  const place = ({ x, z }: Spot): CSSProperties => ({
    left: `${((x - bounds.left) / bounds.width) * 100}%`,
    top: `${((z - bounds.top) / bounds.height) * 100}%`,
  });
  const points = (spots: readonly Spot[]) =>
    spots.map(({ x, z }) => `${x - bounds.left},${z - bounds.top}`).join(' ');
  const hold = {
    onHold: () => setHeld(bounds),
    onLetGo: () => setHeld(null),
    spotOf: ({ clientX, clientY }: Point): Spot | null => {
      const area = box.current?.getBoundingClientRect();
      if (!area) return null;
      return {
        x: bounds.left + ((clientX - area.left) / area.width) * bounds.width,
        z: bounds.top + ((clientY - area.top) / area.height) * bounds.height,
      };
    },
  };
  const change = (person: StagePerson, next: Partial<Spot & { facing: number }>) => {
    const moved = moveIn(shot, person, next);
    if ('shotId' in moved) onShot(moved);
    else onPerson(moved);
  };
  const others = content.shots.filter(({ shotId }) => shotId !== shot.shotId);

  return (
    <>
      <div ref={box} className="stand-top">
        <svg viewBox={`0 0 ${bounds.width} ${bounds.height}`} aria-hidden="true">
          <Grid bounds={bounds} />
          {axis && (
            <>
              <polygon className="stand-wrong" points={points(axis.wrong)} />
              <polyline className="stand-axis" points={points(axis.line)} />
            </>
          )}
          <polygon
            className={classes('stand-view', flipped.has(shot.shotId) && 'flipped')}
            points={points(viewOf(shot.camera, standing, aspectRatio))}
          />
        </svg>
        <span className="stand-back">背景在这一边</span>
        {others.map((other) => (
          <CameraMark
            key={other.shotId}
            number={numberOf(other.shotId)}
            style={place(
              insideOf(cameraSpot(other.camera, standingIn(content.people, other)), bounds),
            )}
            angle={other.camera.angle}
            isFlipped={flipped.has(other.shotId)}
            onSelect={() => onSelect(other.shotId)}
          />
        ))}
        {content.people.map((person) => {
          const { characterId, color } = person;
          const own = standing.find((one) => one.characterId === characterId);
          const name = nameOf(characterId);
          if (!own) {
            return (
              <span key={characterId} className="stand-person gone" style={place(person)}>
                <i style={{ backgroundColor: colorOf(color) }} />
                <b>{name}（不在）</b>
              </span>
            );
          }
          const isOut = !cast.includes(characterId);
          return (
            <Dragged
              key={characterId}
              {...hold}
              className={classes('stand-person', isOut && 'out')}
              style={place(own)}
              label={`${name}的位置`}
              amount={own.x}
              value={`左右 ${own.x} 米，前后 ${own.z} 米${isOut ? '，这个镜头没有出场' : ''}`}
              // 拖出图外的停在边上，不会一下子跑到很远。
              onDrag={(spot) => change(person, placeAt(dragTo(spot, bounds)))}
              onStep={(x, z, isBig) => {
                const step = isBig ? BIG_STEP : STEP;
                change(person, placeAt({ x: own.x + x * step, z: own.z + z * step }));
              }}
            >
              <i style={{ backgroundColor: colorOf(color) }} />
              <b>
                {name}
                {isOut && '（没出场）'}
              </b>
            </Dragged>
          );
        })}
        {content.people.map((person) => {
          const own = standing.find(({ characterId }) => characterId === person.characterId);
          if (!own) return null;
          return (
            <Dragged
              key={person.characterId}
              {...hold}
              // 只给鼠标用。用键盘的在右边有“朝向”，离得再近也选得到。
              isExtra
              className="stand-arrow"
              style={{ ...place(own), ...arrowAt(own.facing) }}
              label={`${nameOf(person.characterId)}的朝向`}
              amount={own.facing}
              value={`${own.facing} 度，${describeFacing(own.facing)}`}
              onDrag={(spot) => change(person, { facing: facingTo(own, spot) })}
              onStep={(x, z, isBig) => {
                const step = (isBig ? 45 : 5) * (x + z);
                change(person, { facing: (own.facing - step + 360) % 360 });
              }}
            />
          );
        })}
        <Dragged
          {...hold}
          className={classes('stand-camera', 'current', flipped.has(shot.shotId) && 'flipped')}
          // 拖出图外的停在边上，松手之前也看得到它。
          style={place(dragTo(cameraSpot(shot.camera, standing), bounds))}
          label={`镜头 ${numberOf(shot.shotId)} 的机位`}
          amount={shot.camera.angle}
          value={`${describeAngle(shot.camera.angle)}，${shot.camera.distance} 米远`}
          onDrag={(spot) =>
            onShot({
              ...shot,
              camera: cameraAt(dragTo(spot, bounds, CAMERA_BEYOND), shot.camera, standing),
            })
          }
          onStep={(x, z, isBig) => {
            const at = cameraSpot(shot.camera, standing);
            const step = isBig ? BIG_STEP : STEP;
            const next = { x: at.x + x * step, z: at.z + z * step };
            onShot({ ...shot, camera: cameraAt(next, shot.camera, standing) });
          }}
        >
          <i style={{ rotate: `${-shot.camera.angle}deg` }} />
          <b>{numberOf(shot.shotId)}</b>
        </Dragged>
      </div>
      {axis && (
        <p className="hint">虚线是两个人的连线。机位到了红的那一边，左右就和别的镜头反了。</p>
      )}
    </>
  );
}

const arrowAt = (facing: number): CSSProperties => {
  const turned = (facing * Math.PI) / 180;
  const [x, y] = [Math.cos(turned) * ARROW, -Math.sin(turned) * ARROW];
  return { translate: `calc(-50% + ${x}px) calc(-50% + ${y}px)`, rotate: `${-facing}deg` };
};

/** 一米一格。 */
function Grid({ bounds: { left, top, width, height } }: { bounds: Bounds }) {
  const lines = (from: number, long: number) =>
    Array.from({ length: Math.ceil(long) + 1 }, (_, index) => Math.ceil(from) + index - from);
  return (
    <path
      className="stand-grid"
      d={[
        ...lines(left, width).map((x) => `M${round(x)} 0V${height}`),
        ...lines(top, height).map((z) => `M0 ${round(z)}H${width}`),
      ].join('')}
    />
  );
}

/** 别的镜头的机位，点一下换到它。 */
function CameraMark({
  number,
  style,
  angle,
  isFlipped,
  onSelect,
}: {
  number: number;
  style: CSSProperties;
  angle: number;
  isFlipped: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={classes('stand-camera', isFlipped && 'flipped')}
      style={style}
      aria-label={`看镜头 ${number} 的机位`}
      onClick={onSelect}
    >
      <i style={{ rotate: `${-angle}deg` }} />
      <b>{number}</b>
    </button>
  );
}

type Point = Pick<PointerEvent, 'clientX' | 'clientY'>;

/** 能拖的一个，方向键也能动。 */
function Dragged({
  className,
  style,
  label,
  amount,
  value,
  spotOf,
  onHold,
  onLetGo,
  onDrag,
  onStep,
  isExtra = false,
  children,
}: {
  className: string;
  style: CSSProperties;
  label: string;
  amount: number;
  /** 现在在哪里，给读屏软件和鼠标提示。 */
  value: string;
  spotOf: (point: Point) => Spot | null;
  onHold: () => void;
  onLetGo: () => void;
  onDrag: (spot: Spot) => void;
  onStep: (x: number, z: number, isBig: boolean) => void;
  /** 别处也能做的，不用 Tab 停在这里。 */
  isExtra?: boolean;
  children?: ReactNode;
}) {
  const isLocked = useLocked(false);
  /** 按下去的地方离它的中间多远，拖的时候不会先跳一下。 */
  const start = useRef<{ from: Spot; at: Spot; moved: boolean } | null>(null);
  const stop = () => {
    if (start.current) onLetGo();
    start.current = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    onStep(step.x, step.z, event.shiftKey);
  };
  return (
    <button
      type="button"
      role="slider"
      // 位置有两个数，读屏软件念 aria-valuetext。
      aria-valuenow={amount}
      aria-valuetext={value}
      aria-label={label}
      title={`${label}：${value}`}
      disabled={isLocked}
      {...(isExtra ? { tabIndex: -1, 'aria-hidden': true } : {})}
      className={className}
      style={style}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const from = spotOf(event);
        const area = event.currentTarget.getBoundingClientRect();
        const at = spotOf({
          clientX: area.left + area.width / 2,
          clientY: area.top + area.height / 2,
        });
        if (!from || !at) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { from, at, moved: false };
        onHold();
      }}
      onPointerMove={(event) => {
        const spot = start.current && spotOf(event);
        if (!start.current || !spot) return;
        const { from, at } = start.current;
        // 只是点了一下、手抖了一点的，不算拖。
        if (Math.hypot(spot.x - from.x, spot.z - from.z) > 0.06) start.current.moved = true;
        if (start.current.moved) onDrag({ x: at.x + spot.x - from.x, z: at.z + spot.z - from.z });
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={onKeyDown}
    >
      {children}
    </button>
  );
}
