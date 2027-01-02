import {
  aimOf,
  cameraSpot,
  isLeftOf,
  pairOf,
  type StageNotes,
  type Standing,
  standingIn,
} from '@green-fruit/previz';
import {
  type AspectRatio,
  STAGE_CAMERA_LIMITS,
  STAGE_FAR,
  type StageCamera,
  type StageContent,
  type StagePerson,
  type StageShot,
} from '@green-fruit/shared';

/** 俯视图里的一处，单位是米：x 往右，z 往下，也就是朝着正面的镜头。 */
export interface Spot {
  x: number;
  z: number;
}
/** 俯视图看得到的范围。 */
export interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

const turn = (degrees: number) => (degrees * Math.PI) / 180;
const degrees = (radians: number) => (radians * 180) / Math.PI;
export const round = (value: number, step = 0.05) =>
  Math.round(Math.round(value / step) * step * 1000) / 1000;
export const clamp = (value: number, { min, max }: { min: number; max: number }) =>
  Math.min(max, Math.max(min, value));

/** 机位拖到这里，是从哪一边、多远。 */
export function cameraAt(
  spot: Spot,
  camera: StageCamera,
  standing: readonly Standing[],
): StageCamera {
  const [x, , z] = aimOf(camera, standing);
  const [right, front] = [spot.x - x, spot.z - z];
  return {
    ...camera,
    angle: Math.round(degrees(Math.atan2(right, front))),
    distance: round(clamp(Math.hypot(right, front), STAGE_CAMERA_LIMITS.distance)),
  };
}
/** 箭头拖到这里，人朝着哪边。0 朝右，90 背对镜头那一边。每 5 度一格。 */
export const facingTo = (from: Spot, to: Spot): number =>
  (Math.round(degrees(Math.atan2(from.z - to.z, to.x - from.x)) / 5) * 5 + 360) % 360;
/** 挪一个人，或者让他转身。他在这个镜头里另外站了地方的，改这个镜头的，不然改全场的。 */
export function moveIn(
  shot: StageShot,
  person: StagePerson,
  next: Partial<Spot & { facing: number }>,
): StageShot | StagePerson {
  const actor = shot.actors.find(({ characterId }) => characterId === person.characterId);
  if (actor?.x === undefined) return { ...person, ...next };
  return {
    ...shot,
    actors: shot.actors.map((one) => (one === actor ? { ...one, ...next } : one)),
  };
}
export const placeAt = ({ x, z }: Spot): Spot => ({
  x: round(clamp(x, { min: -STAGE_FAR, max: STAGE_FAR })),
  z: round(clamp(z, { min: -STAGE_FAR, max: STAGE_FAR })),
});

/** 镜头照得到的那一块，画到比对着的地方远一些。 */
export function viewOf(
  camera: StageCamera,
  standing: readonly Standing[],
  aspectRatio: AspectRatio,
): Spot[] {
  const at = cameraSpot(camera, standing);
  const half = Math.atan((18 / camera.lens) * (aspectRatio === '9:16' ? 9 / 16 : 1));
  const far = (camera.distance + 1.2) / Math.cos(half);
  const edge = (side: number) => {
    const angle = turn(camera.angle) + Math.PI + side * half;
    return { x: at.x + Math.sin(angle) * far, z: at.z + Math.cos(angle) * far };
  };
  return [at, edge(-1), edge(1)];
}

/**
 * 人和这个镜头的机位都看得到，四周留一点。别的机位远的，画在边上（insideOf），不然人会挤成一团，拖不准。
 */
export function boundsOf(people: StageContent['people'], shot: StageShot, ratio: number): Bounds {
  const standing = standingIn(people, shot);
  const spots: Spot[] = [...people, ...standing, cameraSpot(shot.camera, standing)];
  const [xs, zs] = [spots.map(({ x }) => x), spots.map(({ z }) => z)];
  const [left, right] = [Math.min(-1.6, ...xs) - 0.8, Math.max(1.6, ...xs) + 0.8];
  const [top, bottom] = [Math.min(-0.6, ...zs) - 1, Math.max(1.8, ...zs) + 0.7];
  const width = Math.max(right - left, (bottom - top) * ratio);
  const height = width / ratio;
  return {
    left: (left + right - width) / 2,
    top: (top + bottom - height) / 2,
    ...{ width, height },
  };
}

/**
 * 拖的时候最远到哪里：图的边上，机位还能再出去一点。图的四边总在人和机位外面（boundsOf），所以总能往外拖；松手之后图会跟
 * 着放大，可以接着拖。不限制的话，一下子就拖到十几米外了。
 */
export const dragTo = ({ x, z }: Spot, { left, top, width, height }: Bounds, beyond = 0): Spot => ({
  x: clamp(x, { min: left - beyond, max: left + width + beyond }),
  z: clamp(z, { min: top - beyond, max: top + height + beyond }),
});
/** 机位能拖出图外几米。 */
export const CAMERA_BEYOND = 1.5;

/** 在图外面的，挪到最近的边上。只用来画别的镜头的机位，不能用来拖。 */
export const insideOf = ({ x, z }: Spot, { left, top, width, height }: Bounds): Spot => ({
  x: clamp(x, { min: left + width * 0.04, max: left + width * 0.96 }),
  z: clamp(z, { min: top + height * 0.05, max: top + height * 0.9 }),
});

/**
 * 两个人的连线叫轴线。机位都在它的同一边，谁在左谁在右才不会变。照最早看得清他们的那个镜头，左右会反过来的那一边画成红的，
 * 和提醒用的是同一个镜头（reviewStage 的 sides），也只看写了出场的人。没有两个人，或者没有一个镜头看得清谁左谁右时没有。
 */
export interface Axis {
  /** 两头，画到图的外面去。 */
  line: [Spot, Spot];
  /** 左右会反的那一边。 */
  wrong: Spot[];
}
export function axisOf(
  people: StageContent['people'],
  shot: StageShot,
  cast: readonly string[],
  { flips, sides }: StageNotes,
  bounds: Bounds,
): Axis | null {
  const standing = standingIn(people, shot).filter(({ characterId }) => cast.includes(characterId));
  const find = (id: string) => standing.find(({ characterId }) => characterId === id);
  const flip = flips.find(({ flipped }) => flipped === shot.shotId);
  const aimed = standing.filter(({ characterId }) => shot.camera.aims.includes(characterId));
  // 已经反了的，画反了的那两个人。
  const [one, other] = flip ? [find(flip.a), find(flip.b)] : aimed.length >= 2 ? aimed : standing;
  const side = one && other && sides.get(pairOf(one.characterId, other.characterId));
  if (!one || !other || !side) return null;
  const [a, b] = side.left === one.characterId ? [one, other] : [other, one];
  const [x, z] = [b.x - a.x, b.z - a.z];
  const long = Math.hypot(x, z);
  if (long < 0.05) return null;
  const far = bounds.width + bounds.height + STAGE_FAR;
  const end = (to: number) => ({
    x: a.x + (x / long) * far * to,
    z: a.z + (z / long) * far * to,
  });
  const line: [Spot, Spot] = [end(-1), end(1)];
  /** 从连线的一边推出去。 */
  const push = ({ x: left, z: top }: Spot, to: number) => ({
    x: left - (z / long) * far * to,
    z: top + (x / long) * far * to,
  });
  const middle = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const to = isLeftOf(a, b, push(middle, 1)) ? -1 : 1;
  return { line, wrong: [line[0], line[1], push(line[1], to), push(line[0], to)] };
}
