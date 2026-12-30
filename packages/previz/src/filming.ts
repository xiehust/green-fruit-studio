import { add, mix, mixVec, progress, radians, scale, smooth, subtract, type Vec } from './math.ts';
import type { CameraState, ShotSpan, Take, Target } from './vocabulary.ts';

/** 这一刻镜头在哪里，看着哪里。 */
export interface Camera {
  at: Vec;
  look: Vec;
  roll: number;
  /** 画面长的那一边看到多少度。 */
  view: number;
}

/** 全画幅相机的长边是 36 毫米。 */
const viewOf = (lens: number) => (2 * Math.atan(18 / lens) * 180) / Math.PI;

/** 第几个镜头、怎样动，由这一段的镜头决定；震动只抖一点点，每次都一样。 */
export function filmAt(
  takes: readonly Take[],
  shots: readonly ShotSpan[],
  t: number,
  whereIs: (target: Target) => Vec,
): Camera {
  const shot = Math.max(
    0,
    shots.findLastIndex(({ start }) => t >= start - 1e-6),
  );
  const take = takes.find((one) => one.shot === shot + 1);
  if (!take) throw new Error('这个镜头没有写怎么拍');
  let camera = placed(take.start, whereIs);
  let before = take.start;
  for (const { time, end, ease } of take.moves.toSorted((a, b) => a.time[0] - b.time[0])) {
    if (t < time[0]) break;
    const u = progress(t, ...time);
    camera = between(before, end, camera, ease === 'smooth' ? smooth(u) : u, whereIs);
    before = end;
  }
  let shift: Vec = [0, 0, 0];
  for (const { time, amount } of take.shakes) {
    if (t < time[0] || t > time[1]) continue;
    const left = (1 - progress(t, ...time)) * amount * 0.07;
    shift = add(shift, [
      left * 0.6 * Math.sin(t * 71),
      left * Math.sin(t * 93 + 1),
      left * 0.4 * Math.sin(t * 57 + 2),
    ]);
  }
  return { ...camera, at: add(camera.at, shift), look: add(camera.look, shift) };
}

function placed(state: CameraState, whereIs: (target: Target) => Vec): Camera {
  const look = whereIs(state.look);
  return { at: state.at ?? around(state, look), look, roll: state.roll, view: viewOf(state.lens) };
}
/** 绕着看的地方，angle 是从哪一边，height 是离地面多高。 */
function around({ angle, distance, height }: CameraState, look: Vec): Vec {
  const turned = radians(angle);
  return [look[0] + Math.sin(turned) * distance, height, look[2] + Math.cos(turned) * distance];
}

function between(
  from: CameraState,
  to: CameraState,
  now: Camera,
  u: number,
  whereIs: (target: Target) => Vec,
): Camera {
  if (u >= 1) return placed(to, whereIs);
  const look = mixVec(whereIs(from.look), whereIs(to.look), u);
  const lens = mix(from.lens, to.lens, u);
  const turned = { roll: mix(from.roll, to.roll, u), view: viewOf(lens), look };
  // 都是绕着拍的，角度和远近各走各的，走出来是弧线；有一头固定的，直着过去。
  if (from.at === null && to.at === null) {
    const state = {
      ...to,
      angle: mix(from.angle, to.angle, u),
      distance: mix(from.distance, to.distance, u),
      height: mix(from.height, to.height, u),
    };
    return { ...turned, at: around(state, look) };
  }
  return { ...turned, at: mixVec(now.at, placed(to, whereIs).at, u) };
}

/** 右、上、前三个方向。 */
export function axesOf({ at, look, roll }: Pick<Camera, 'at' | 'look' | 'roll'>): {
  right: Vec;
  up: Vec;
  front: Vec;
} {
  const line = subtract(look, at);
  const far = Math.hypot(...line) || 1;
  const front = scale(line, 1 / far);
  const flat = Math.hypot(front[0], front[2]);
  // 正着往下看时，画面上方是远处。
  const side: Vec = flat < 1e-4 ? [1, 0, 0] : [-front[2] / flat, 0, front[0] / flat];
  const above: Vec = [
    side[1] * front[2] - side[2] * front[1],
    side[2] * front[0] - side[0] * front[2],
    side[0] * front[1] - side[1] * front[0],
  ];
  const [cos, sin] = [Math.cos(radians(roll)), Math.sin(radians(roll))];
  return {
    right: add(scale(side, cos), scale(above, sin)),
    up: add(scale(above, cos), scale(side, -sin)),
    front,
  };
}
