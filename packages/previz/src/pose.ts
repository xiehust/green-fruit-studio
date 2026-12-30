import { add, mix, normalize, radians, scale, type Vec } from './math.ts';
import type { Joints } from './vocabulary.ts';

/*
 * 一个人的样子：髋、上身、头、两腿、两臂、手里长东西的方向。都按身高 1.7 米写，画的时候再按身高放大。
 *
 * 脚写在“人站的地方”的坐标里（前是 x，右是 z），手写在胸口的坐标里、从两肩中间算起：蹲下时脚还踩在原地，转身时手跟着转。
 */

/** 身高 1.7 米的人各处多长。 */
export const BODY = {
  height: 1.7,
  standing: 0.918,
  hipWidth: 0.095,
  thigh: 0.43,
  shin: 0.42,
  ankle: 0.07,
  /** 髋到腰，腰到两肩中间，腰到脖子根，脖子根到头的中间。 */
  waist: 0.1,
  shoulders: 0.4,
  neck: 0.45,
  head: 0.15,
  shoulderWidth: 0.19,
  upperArm: 0.29,
  forearm: 0.27,
} as const;

/** 每一组的先后见下面的注释。 */
export interface Pose {
  /** 往前、高度、往右，往前倒、往右倒、往左转多少度。 */
  hips: number[];
  /** 上身：往前弯、往右弯、往左转。 */
  torso: number[];
  /** 头：低头、往左转、往右歪。 */
  head: number[];
  /** 脚腕在哪里（3），膝盖朝着哪里弯（3），脚尖抬多少度，腿是不是跟着髋一起转（0 到 1）。 */
  leftLeg: number[];
  rightLeg: number[];
  /** 手在哪里（3），胳膊肘朝着哪里（3）。 */
  leftArm: number[];
  rightArm: number[];
  /** 手里长的东西指着哪里（3）。 */
  weapon: number[];
}
export type Group = keyof Pose;
export const GROUPS: readonly Group[] = [
  'hips',
  'torso',
  'head',
  'leftLeg',
  'rightLeg',
  'leftArm',
  'rightArm',
  'weapon',
];
export type Partly = Partial<Pose>;

/** 右边是 1，左边是 -1。 */
export const SIDE = { leftLeg: -1, rightLeg: 1, leftArm: -1, rightArm: 1 } as const;

export const foot = (
  at: Vec,
  {
    knee = [at[0] + 1, 0.5, at[2]],
    toe = 0,
    free = 0,
  }: { knee?: Vec; toe?: number; free?: number } = {},
): number[] => [...at, ...knee, toe, free];
export const hand = (at: Vec, elbow?: Vec): number[] => [
  ...at,
  // 平常胳膊肘在手的下后方。
  ...(elbow ?? [at[0] * 0.4 - 0.15, at[1] * 0.5 - 0.2, at[2] * 1.4]),
];

/** 自己写角度的胳膊：raise 往前抬，side 往外张，bend 弯胳膊肘，twist 让小臂往里转。 */
export function armByAngles(
  side: number,
  {
    raise = 0,
    out = 0,
    bend = 0,
    twist = 0,
  }: { raise?: number; out?: number; bend?: number; twist?: number },
): number[] {
  const [r, s, b, w] = [raise, out, bend, twist].map(radians) as [number, number, number, number];
  const upper: Vec = [Math.sin(r) * Math.cos(s), -Math.cos(r) * Math.cos(s), side * Math.sin(s)];
  const front: Vec = [Math.cos(r), Math.sin(r), 0];
  const inward: Vec = normalize([
    Math.sin(r) * Math.sin(s),
    -Math.cos(r) * Math.sin(s),
    -side * Math.cos(s),
  ]);
  const toward = add(scale(front, Math.cos(w)), scale(inward, Math.sin(w)));
  const lower = add(scale(upper, Math.cos(b)), scale(toward, Math.sin(b)));
  const shoulder: Vec = [0, 0, side * BODY.shoulderWidth];
  const elbow = add(shoulder, scale(upper, BODY.upperArm));
  const end = add(elbow, scale(lower, BODY.forearm));
  // 伸直的胳膊看不出胳膊肘朝哪边，往后指一点，免得突然翻过去。
  return [...end, ...add(elbow, scale(front, -0.05))];
}

/** 自己写角度的腿，跟着髋一起转：raise 往前抬，side 往外张，bend 弯膝盖。 */
export function legByAngles(
  side: number,
  {
    raise = 0,
    out = 0,
    bend = 0,
    toe = 0,
  }: { raise?: number; out?: number; bend?: number; toe?: number },
): number[] {
  const [r, s, b] = [raise, out, bend].map(radians) as [number, number, number];
  const upper: Vec = [Math.sin(r) * Math.cos(s), -Math.cos(r) * Math.cos(s), side * Math.sin(s)];
  const back: Vec = [-Math.cos(r), -Math.sin(r), 0];
  const lower = add(scale(upper, Math.cos(b)), scale(back, Math.sin(b)));
  const knee = add([0, 0, side * BODY.hipWidth], scale(upper, BODY.thigh));
  const end = add(knee, scale(lower, BODY.shin));
  return [...end, ...add(knee, scale(back, -0.1)), toe, 1];
}

/** 站着，胳膊垂下来。 */
export const STAND: Pose = {
  hips: [0, BODY.standing, 0, 0, 0, 0],
  torso: [0, 0, 0],
  head: [0, 0, 0],
  leftLeg: foot([0.02, BODY.ankle, -0.12]),
  rightLeg: foot([-0.02, BODY.ankle, 0.12]),
  leftArm: armByAngles(-1, { raise: 4, out: 9, bend: 14 }),
  rightArm: armByAngles(1, { raise: 2, out: 9, bend: 14 }),
  weapon: [0.6, 0.78, 0.15],
};

/** 从 from 往 to 走 t。to 里没有写的组不变。 */
export function blend(from: Pose, to: Partly, t: number): Pose {
  if (t <= 0) return from;
  const next = { ...from };
  for (const group of GROUPS) {
    const goal = to[group];
    if (goal) next[group] = from[group].map((one, index) => mix(one, goal[index] ?? one, t));
  }
  return next;
}

/** 人写的关节角度。没有写到的部分不管。 */
export function fromJoints(joints: Joints): Partly {
  const pose: Partly = {};
  const { body, hips, head, leftArm, rightArm, leftLeg, rightLeg, weapon } = joints;
  if (hips) {
    const { down, forward, pitch, roll, turn } = hips;
    pose.hips = [forward ?? 0, BODY.standing - (down ?? 0), 0, pitch ?? 0, roll ?? 0, turn ?? 0];
  }
  if (body) pose.torso = [body.lean ?? 0, body.side ?? 0, body.turn ?? 0];
  if (head) pose.head = [head.nod ?? 0, head.turn ?? 0, head.tilt ?? 0];
  for (const [group, given] of [
    ['leftArm', leftArm],
    ['rightArm', rightArm],
  ] as const) {
    if (!given) continue;
    const { raise, side, bend, twist } = given;
    pose[group] = armByAngles(SIDE[group], {
      raise: raise ?? 0,
      out: side ?? 0,
      bend: bend ?? 0,
      twist: twist ?? 0,
    });
  }
  for (const [group, given] of [
    ['leftLeg', leftLeg],
    ['rightLeg', rightLeg],
  ] as const) {
    if (!given) continue;
    const { raise, side, bend } = given;
    pose[group] = legByAngles(SIDE[group], {
      raise: raise ?? 0,
      out: side ?? 0,
      bend: bend ?? 0,
    });
  }
  if (weapon) pose.weapon = pointing(weapon.raise ?? 0, weapon.side ?? 0);
  return pose;
}

/** 0 度朝前，raise 往上，side 往右。 */
export function pointing(raise: number, side = 0): number[] {
  const [r, s] = [radians(raise), radians(side)];
  return [Math.cos(r) * Math.cos(s), Math.sin(r), Math.cos(r) * Math.sin(s)];
}
