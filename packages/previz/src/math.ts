/** 右是 x，上是 y，朝着看的人是 z。单位是米。 */
export type Vec = readonly [number, number, number];
/** 先后是 x、y、z、w。 */
export type Quat = readonly [number, number, number, number];

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const subtract = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec, by: number): Vec => [a[0] * by, a[1] * by, a[2] * by];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const distance = (a: Vec, b: Vec): number => length(subtract(a, b));
export const length = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
/** 太短的没有方向，用 fallback。 */
export function normalize(a: Vec, fallback: Vec = [0, 1, 0]): Vec {
  const size = length(a);
  return size < 1e-6 ? fallback : scale(a, 1 / size);
}
export const mix = (from: number, to: number, t: number): number => from + (to - from) * t;
export const mixVec = (a: Vec, b: Vec, t: number): Vec => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];
export const clamp = (value: number, min = 0, max = 1): number =>
  Math.min(max, Math.max(min, value));
/** 慢慢起、慢慢停。 */
export const smooth = (t: number): number => {
  const x = clamp(t);
  return x * x * (3 - 2 * x);
};
/** t 走到 from 和 to 之间的几成。 */
export const progress = (t: number, from: number, to: number): number =>
  to <= from ? (t >= to ? 1 : 0) : clamp((t - from) / (to - from));
export const radians = (degrees: number): number => (degrees * Math.PI) / 180;
export const degrees = (angle: number): number => (angle * 180) / Math.PI;
/** 两个角度差多少，在 -180 到 180 之间。 */
export const angleBetween = (from: number, to: number): number =>
  ((((to - from) % 360) + 540) % 360) - 180;

export const NO_TURN: Quat = [0, 0, 0, 1];
export function turnAbout(axis: Vec, angle: number): Quat {
  const half = radians(angle) / 2;
  const sine = Math.sin(half);
  return [axis[0] * sine, axis[1] * sine, axis[2] * sine, Math.cos(half)];
}
/** 先转 b，再转 a。 */
export const combine = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const inverse = (a: Quat): Quat => [-a[0], -a[1], -a[2], a[3]];
export function rotate(by: Quat, v: Vec): Vec {
  const axis: Vec = [by[0], by[1], by[2]];
  const twice = scale(cross(axis, v), 2);
  return add(add(v, scale(twice, by[3])), cross(axis, twice));
}
/** 把朝上的东西转到朝着 direction。direction 的长度要是 1。 */
export function pointUpTo(direction: Vec): Quat {
  const [x, y, z] = direction;
  if (y < -0.999999) return [1, 0, 0, 0];
  const size = Math.sqrt((1 + y) * 2);
  return [z / size, 0, -x / size, size / 2];
}

/** 一处的位置和朝向。 */
export interface Frame {
  at: Vec;
  turn: Quat;
}
export const toWorld = (frame: Frame, v: Vec): Vec => add(frame.at, rotate(frame.turn, v));
export const toLocal = (frame: Frame, v: Vec): Vec =>
  rotate(inverse(frame.turn), subtract(v, frame.at));

/** 两段直线最近的地方离多远。 */
export function apart([a, b]: readonly [Vec, Vec], [c, d]: readonly [Vec, Vec]): number {
  const [one, other, between] = [subtract(b, a), subtract(d, c), subtract(a, c)];
  const [aa, bb, ab] = [dot(one, one), dot(other, other), dot(one, other)];
  const [ac, bc] = [dot(one, between), dot(other, between)];
  const flat = aa * bb - ab * ab;
  let s = flat > 1e-9 ? clamp((ab * bc - bb * ac) / flat) : 0;
  const t = bb > 1e-9 ? clamp((ab * s + bc) / bb) : 0;
  // t 碰到头了，再从那一头找回来。
  s = aa > 1e-9 ? clamp((ab * t - ac) / aa) : 0;
  return length(subtract(add(a, scale(one, s)), add(c, scale(other, t))));
}

/**
 * 两节的胳膊或腿：根在 from，末端要到 to，中间的关节朝着 toward 弯。够不到时伸直，末端停在够得到的地方。
 */
export function bend(
  from: Vec,
  to: Vec,
  upper: number,
  lower: number,
  toward: Vec,
): { joint: Vec; end: Vec } {
  const line = subtract(to, from);
  const direction = normalize(line, [0, -1, 0]);
  const reach = clamp(length(line), Math.abs(upper - lower) + 0.01, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along));
  const pole = subtract(toward, from);
  const side = normalize(
    subtract(pole, scale(direction, dot(pole, direction))),
    normalize(cross(direction, [0, 0, 1]), [1, 0, 0]),
  );
  return {
    joint: add(from, add(scale(direction, along), scale(side, out))),
    end: add(from, scale(direction, reach)),
  };
}

/** 用同一个种子，每次都得到同样的一串数。 */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let one = Math.imul(state ^ (state >>> 15), 1 | state);
    one = (one + Math.imul(one ^ (one >>> 7), 61 | one)) ^ one;
    return ((one ^ (one >>> 14)) >>> 0) / 4294967296;
  };
}
