import { mix, normalize, progress, radians, scale, smooth, type Vec } from './math.ts';
import {
  armByAngles,
  BODY,
  blend,
  foot,
  fromJoints,
  GROUPS,
  type Group,
  hand,
  type Partly,
  type Pose,
  pointing,
  STAND,
} from './pose.ts';
import type { Action, ActionOf, Target } from './vocabulary.ts';

/** 正在算的这一刻，这个人周围的情况。 */
export interface Moment {
  /** 一个地方在这个人胸口的坐标里，从两肩中间算起，按身高 1.7 米算。 */
  inReach(target: Target): Vec;
  holding: Holding;
  /** 挥到几成就碰到了，停在那里。没有碰到是 1。 */
  stopOf(swing: Action): number;
}
/** 手里拿着什么：没有，一只手、两只手拿着长的，一只手、两只手捧着圆的。 */
export type Holding = 'none' | 'one' | 'two' | 'round' | 'armful';

/** 一个动作管哪几组，每一刻是什么样子，占几成。 */
export interface Acting {
  time: readonly [number, number];
  groups: readonly Group[];
  /** 这几组是顺带的，例如走路时摆的胳膊：同时另有动作管它们时，让给那个动作。 */
  soft?: readonly Group[];
  at(t: number, moment: Moment): Partly;
  /** 占几成。不写就是在开头很快换过去，之后一直保持，直到别的动作接手。 */
  weight?(t: number): number;
}

const ARMS = ['leftArm', 'rightArm', 'weapon'] as const;
const LEGS = ['hips', 'leftLeg', 'rightLeg'] as const;
/** 从前一个样子换过来最多用多久。 */
const EASE = 0.22;
/** 打完一下，多久回到平常。 */
const RETURN = 0.3;

const quickly = ([from, to]: readonly [number, number]) => {
  const end = from + Math.min(EASE, (to - from) * 0.5);
  return (t: number) => smooth(progress(t, from, end));
};
const gradually =
  ([from, to]: readonly [number, number]) =>
  (t: number) =>
    smooth(progress(t, from, to));

/** 几个关键的样子，按几成的时候是哪一个排好，中间补上。 */
function keyed(keys: readonly (readonly [at: number, pose: Partly])[]) {
  const [first] = keys;
  if (!first) throw new Error('至少要有一个样子');
  return (u: number): Partly => {
    let index = keys.findIndex(([at]) => at >= u);
    if (index === 0) return first[1];
    if (index === -1) index = keys.length - 1;
    const [before, after] = [keys[index - 1] ?? first, keys[index] ?? first];
    const t = smooth(progress(u, before[0], after[0]));
    return blend({ ...STAND, ...before[1] }, after[1], t);
  };
}
/** 只留管的那几组。 */
const only = (pose: Partly, groups: readonly Group[]): Partly =>
  Object.fromEntries(groups.flatMap((group) => (pose[group] ? [[group, pose[group]]] : [])));

// ---- 站着、拿着东西时的胳膊 ----

/** 拿着东西，没有别的动作时。 */
export const CARRY: Record<Holding, Partly> = {
  none: {},
  one: {
    rightArm: hand([0.24, -0.3, 0.27]),
    weapon: pointing(48, 8),
  },
  two: {
    rightArm: hand([0.4, -0.16, 0.06], [0.05, -0.32, 0.36]),
    leftArm: hand([0.22, -0.34, -0.1], [-0.06, -0.36, -0.34]),
    weapon: pointing(42, 26),
  },
  round: { rightArm: hand([0.3, -0.24, 0.2]) },
  armful: { rightArm: hand([0.33, -0.22, 0.12]), leftArm: hand([0.33, -0.22, -0.12]) },
};
/** 两手拿着时，左手在右手后面多远。 */
export const GRIP = 0.36;

const GUARD: Partly = {
  leftArm: hand([0.33, -0.02, -0.1], [0.12, -0.26, -0.24]),
  rightArm: hand([0.26, -0.06, 0.12], [0.06, -0.28, 0.27]),
};

// ---- 蹲、跪、坐、倒 ----

const CROUCH = (depth: number): Partly => ({
  hips: [-0.12 * depth, BODY.standing - 0.56 * depth, 0, 6 * depth, 0, 0],
  torso: [34 * depth, 0, 0],
  leftLeg: foot([0.12, BODY.ankle, -0.17], { knee: [1.2, 0.4, -0.5] }),
  rightLeg: foot([-0.16, BODY.ankle + 0.03, 0.17], { knee: [1, 0.3, 0.55], toe: -18 }),
});
const KNEEL_ONE: Partly = {
  hips: [-0.04, 0.5, 0, 0, 0, 0],
  torso: [10, 0, 0],
  leftLeg: foot([0.36, BODY.ankle, -0.12], { knee: [1.4, 0.9, -0.14] }),
  rightLeg: foot([-0.4, 0.09, 0.12], { knee: [0.3, -0.6, 0.12], toe: -70 }),
};
const KNEEL_BOTH: Partly = {
  hips: [-0.1, 0.47, 0, 0, 0, 0],
  torso: [8, 0, 0],
  leftLeg: foot([-0.43, 0.08, -0.12], { knee: [0.3, -0.6, -0.13], toe: -75 }),
  rightLeg: foot([-0.43, 0.08, 0.12], { knee: [0.3, -0.6, 0.13], toe: -75 }),
};
const SIT = (height: number): Partly => ({
  // 站在椅子前面坐下去，脚不动。
  hips: [-0.4, height + 0.1, 0, 0, 0, 0],
  torso: [2, 0, 0],
  leftLeg: foot([0.06, BODY.ankle, -0.13], { knee: [1, 0.8, -0.15] }),
  rightLeg: foot([0.02, BODY.ankle, 0.13], { knee: [1, 0.8, 0.15] }),
  leftArm: hand([0.3, -0.42, -0.14]),
  rightArm: hand([0.3, -0.42, 0.14]),
});
/** 倒下去倒了几成。脚留在原地，身子绕着脚倒。 */
function lying(way: 'back' | 'front', part: number): Partly {
  const sign = way === 'back' ? -1 : 1;
  const angle = 90 * part;
  const reach = BODY.standing * 0.96;
  const give = Math.sin(Math.PI * part) * 0.12;
  const hips: Vec = [
    sign * reach * Math.sin(radians(angle)) * (1 - give),
    0.13 + (reach - 0.06) * Math.cos(radians(angle)) * (1 - give),
    0,
  ];
  const open = smooth(part);
  return {
    hips: [...hips, sign * angle, 0, 0],
    torso: [sign * -8 * Math.sin(Math.PI * part), 0, 0],
    head: [sign * -14 * (1 - open), 0, 0],
    leftLeg: foot([0, BODY.ankle, -0.14], {
      knee: [sign * -0.4, 1, -0.3],
      toe: way === 'back' ? 60 * part : -70 * part,
    }),
    rightLeg: foot([0.06 * sign, BODY.ankle, 0.15], {
      knee: [sign * -0.4, 1, 0.35],
      toe: way === 'back' ? 60 * part : -70 * part,
    }),
    ...(way === 'back'
      ? {
          leftArm: hand([mix(0.3, 0.02, open), mix(0.05, -0.2, open), -0.5]),
          rightArm: hand([mix(0.3, 0.02, open), mix(0.1, -0.05, open), 0.52]),
        }
      : {
          leftArm: hand([mix(0.35, 0.05, open), 0.1, -0.36]),
          rightArm: hand([mix(0.35, 0.05, open), 0.14, 0.36]),
        }),
  };
}

// ---- 挥、打、踢、挡 ----

/** 拿着东西的手和东西指的方向：手在肩膀前面的一圈上，角度从前方往上数。 */
function overhead(raise: number, weapon: number, side: number, two: boolean): Partly {
  const at = scale(pointing(raise) as unknown as Vec, 0.47);
  return holding([at[0], at[1] - 0.04, side], pointing(weapon), two);
}
/** 一手拿的只管右手；两手拿的，左手的位置由右手和东西的方向决定。 */
const holding = (at: Vec, weapon: number[], two: boolean): Partly => ({
  rightArm: hand(at, [at[0] * 0.3 - 0.1, at[1] * 0.5 - 0.15, 0.42]),
  weapon,
  ...(two ? {} : { leftArm: hand([0.18, -0.18, -0.3]) }),
});

/** 举到最高、开始往下打，是几成的时候。 */
export const SWING_TOP = 0.42;
function swinging(action: ActionOf<'swing'>): Acting {
  const { time, options } = action;
  const { style, amount } = options;
  const [from, to] = time;
  const more = (angle: number) => angle * amount;
  const at = (two: boolean) => {
    const side = two ? 0.05 : 0.16;
    switch (style) {
      case 'overhead':
        return keyed([
          [0, { torso: [-4, 0, 0], ...overhead(60, 80, side, two) }],
          [0.45, { torso: [more(-16), 0, 0], ...overhead(more(98), more(140), side, two) }],
          [0.78, { torso: [more(30), 0, 0], ...overhead(-8, 12, side, two) }],
          [1, { torso: [more(38), 0, 0], ...overhead(-26, 10, side, two) }],
        ]);
      case 'up':
        return keyed([
          [0, { torso: [10, 0, 0], ...overhead(-50, -40, side, two) }],
          [0.4, { torso: [more(26), 0, 0], ...overhead(-62, more(-75), side, two) }],
          [0.78, { torso: [-6, 0, 0], ...overhead(more(48), more(70), side, two) }],
          [1, { torso: [more(-12), 0, 0], ...overhead(more(72), more(95), side, two) }],
        ]);
      case 'thrust':
        return keyed([
          [0, { torso: [0, 0, 0], ...holding([0.2, -0.12, side + 0.05], pointing(6), two) }],
          [
            0.45,
            { torso: [-6, 0, more(-24)], ...holding([0.08, -0.14, side + 0.14], pointing(4), two) },
          ],
          [0.7, { torso: [more(20), 0, more(16)], ...holding([0.5, 0, side], pointing(2), two) }],
          [
            1,
            { torso: [more(16), 0, more(12)], ...holding([0.46, -0.02, side], pointing(2), two) },
          ],
        ]);
      default: {
        // 往左挥的从右边起，往右挥的反过来。转一圈的和往左挥一样，身子另外转。
        const way = style === 'right' ? -1 : 1;
        const sweep = (arm: number, weapon: number, turn: number, up: number): Partly => {
          const [x = 0, , z = 0] = pointing(0, arm);
          return {
            torso: [6, 0, turn],
            ...holding([x * 0.45, up, z * 0.4 + side], pointing(up * 60, weapon), two),
          };
        };
        return keyed([
          [0, sweep(way * 40, way * 60, way * -14, 0.02)],
          [0.42, sweep(way * more(78), way * more(118), way * more(-42), 0.06)],
          [0.76, sweep(way * more(-28), way * more(-46), way * more(24), -0.06)],
          [1, sweep(way * more(-50), way * more(-88), way * more(38), -0.1)],
        ]);
      }
    }
  };
  const [one, two] = [at(false), at(true)];
  return {
    time,
    groups: ['torso', ...ARMS],
    at: (t, { holding: held, stopOf }) =>
      (held === 'two' ? two : one)(Math.min(progress(t, from, to), stopOf(action))),
  };
}

function punching({ time, options }: ActionOf<'punch'>): Acting {
  const { hand: which, style, at: target, amount } = options;
  const [from, to] = time;
  const side = which === 'right' ? 1 : -1;
  const own = which === 'right' ? 'rightArm' : 'leftArm';
  const guard = GUARD[own] ?? [];
  return {
    time,
    groups: ['torso', 'leftArm', 'rightArm'],
    at(t, moment) {
      const u = progress(t, from, to);
      const goal = target ? moment.inReach(target) : ([0.6, 0.08, 0] as Vec);
      const line = normalize(goal, [1, 0, 0]);
      const hit = scale(line, 0.55 * Math.min(1.05, 0.75 + amount * 0.25));
      const paths = {
        straight: [
          [0, guard],
          [0.35, hand([0.12, -0.06, side * 0.2], [-0.2, -0.22, side * 0.34])],
          [0.6, hand([hit[0], hit[1], hit[2]], [0.2, -0.08, side * 0.24])],
        ],
        hook: [
          [0, guard],
          [0.35, hand([0.1, 0, side * 0.44], [-0.1, -0.06, side * 0.6])],
          [0.6, hand([hit[0] * 0.8, hit[1], -side * 0.08], [0.24, 0.02, side * 0.5])],
        ],
        upper: [
          [0, guard],
          [0.35, hand([0.12, -0.42, side * 0.18], [-0.16, -0.3, side * 0.3])],
          [0.6, hand([0.36, hit[1] + 0.16, side * 0.02], [0.3, -0.14, side * 0.14])],
        ],
      }[style] as [number, number[]][];
      const turn = side * 26 * amount;
      const turns = [0, -turn * 0.6, turn] as const;
      return keyed([
        ...paths.map(([when, arm], index): readonly [number, Partly] => [
          when,
          { ...GUARD, torso: [6, 0, turns[index] ?? 0], [own]: arm },
        ]),
        [1, { ...GUARD, torso: [4, 0, 0] }],
      ])(u);
    },
  };
}

function kicking({ time, options }: ActionOf<'kick'>): Acting {
  const { leg, height, style } = options;
  const [from, to] = time;
  const side = leg === 'right' ? 1 : -1;
  const own = leg === 'right' ? 'rightLeg' : 'leftLeg';
  const other = leg === 'right' ? 'leftLeg' : 'rightLeg';
  const stand = foot([0, BODY.ankle, side * -0.04]);
  const lean = style === 'side' ? [-8, -side * 34, 0] : [-22, 0, 0];
  const pose = (at: Vec, torso: number[], knee: Vec, toe: number): Partly => ({
    ...GUARD,
    hips: [0, BODY.standing - 0.03, side * -0.05, 0, 0, side * (style === 'side' ? -50 : 14)],
    torso,
    [own]: foot(at, { knee, toe }),
    [other]: stand,
  });
  const away = Math.sqrt(Math.max(0.04, 0.8 ** 2 - (height - 0.88) ** 2));
  const act = keyed([
    [0, pose([-0.2, BODY.ankle, side * 0.12], [0, 0, 0], [1, 0.6, side * 0.12], -20)],
    [0.35, pose([0.12, 0.52, side * 0.12], [-6, 0, 0], [1.2, 1.4, side * 0.1], -20)],
    [
      0.55,
      pose(
        [away, height, side * 0.04],
        lean,
        [1.5, height + 0.6, side * 0.1],
        style === 'side' ? 60 : 30,
      ),
    ],
    [0.7, pose([away * 0.8, height * 0.9, side * 0.05], lean, [1.5, height + 0.4, side * 0.1], 20)],
    [1, pose([0.04, BODY.ankle, side * 0.14], [0, 0, 0], [1, 0.6, side * 0.14], 0)],
  ]);
  return {
    time,
    groups: ['hips', 'torso', 'leftLeg', 'rightLeg'],
    soft: ['leftArm', 'rightArm'],
    at: (t) => act(progress(t, from, to)),
  };
}

function blocking({ time, options }: ActionOf<'block'>): Acting {
  const { high } = options;
  const up = high ? 0.42 : 0.14;
  const bare: Partly = {
    torso: [high ? -6 : 4, 0, 0],
    leftArm: hand([0.3, up, 0.04], [0.26, up - 0.26, -0.34]),
    rightArm: hand([0.36, up + 0.05, -0.04], [0.3, up - 0.24, 0.34]),
  };
  const across: Partly = {
    torso: [high ? -6 : 2, 0, 0],
    rightArm: hand([0.36, up + 0.04, 0.2], [0.14, up - 0.3, 0.44]),
    leftArm: hand([0.36, up - 0.02, -0.26], [0.14, up - 0.3, -0.44]),
    // 横在前面，两手撑开。
    weapon: [0.02, 0.14, 0.99],
  };
  // 一手拿的握在一头：往上挡的从右往左横过去，另一只手托着；平常的斜着竖在身前，左右扫过来的都挡得住。
  const single: Partly = high
    ? {
        torso: [-6, 0, 0],
        rightArm: hand([0.34, up, 0.36], [0.12, up - 0.3, 0.5]),
        leftArm: hand([0.36, up + 0.08, -0.2], [0.14, up - 0.26, -0.42]),
        weapon: [0.06, 0.18, -0.98],
      }
    : {
        torso: [2, 0, 0],
        rightArm: hand([0.38, -0.14, 0.14], [0.06, -0.34, 0.36]),
        leftArm: hand([0.24, -0.16, -0.22]),
        weapon: [0.14, 0.94, -0.3],
      };
  return {
    time,
    groups: ['torso', ...ARMS],
    at: (_, { holding: held }) => (held === 'two' ? across : held === 'one' ? single : bare),
    weight: gradually(time),
  };
}

// ---- 跳、飞、挨打 ----

const JUMPING = (landing: number): Partly => ({
  hips: [0, BODY.standing, 0, 4, 0, 0],
  torso: [mix(-6, 22, landing), 0, 0],
  leftLeg: foot([0.26, 0.42, -0.12], { knee: [1.4, 1.3, -0.14], toe: -20 }),
  rightLeg: foot([-0.4, 0.3, 0.12], { knee: [0.8, 0.2, 0.14], toe: -50 }),
  leftArm: armByAngles(-1, { raise: mix(110, 50, landing), out: 24, bend: 40 }),
  rightArm: armByAngles(1, { raise: mix(80, 50, landing), out: 30, bend: 40 }),
});
const CURLED: Partly = {
  hips: [0, 0.8, 0, 0, 0, 0],
  torso: [46, 0, 0],
  leftLeg: [0.3, -0.34, -0.1, 0.7, 0.2, -0.12, 0, 1],
  rightLeg: [0.26, -0.36, 0.1, 0.7, 0.2, 0.12, 0, 1],
  leftArm: hand([0.3, -0.36, -0.12]),
  rightArm: hand([0.3, -0.36, 0.12]),
};
function jumping({ time, options }: ActionOf<'jump'>, chained: boolean): Acting {
  const [from, to] = time;
  const { flip } = options;
  const start = chained ? 0 : 0.2;
  const crouch = CROUCH(0.5);
  const act = keyed([
    [0, chained ? JUMPING(0) : STAND],
    ...(chained ? [] : ([[0.12, crouch]] as const)),
    [start + 0.12, flip ? CURLED : JUMPING(0)],
    [0.8, flip ? CURLED : JUMPING(0.5)],
    [
      0.97,
      {
        ...STAND,
        torso: [18, 0, 0],
        leftLeg: foot([0.16, BODY.ankle, -0.15]),
        rightLeg: foot([-0.16, BODY.ankle, 0.15]),
      },
    ],
    [1, CROUCH(0.45)],
  ]);
  return {
    time: [from, to + RETURN],
    groups: LEGS,
    soft: ['torso', 'leftArm', 'rightArm'],
    at(t) {
      if (t > to)
        return blend({ ...STAND, ...CROUCH(0.45) }, STAND, smooth(progress(t, to, to + RETURN)));
      const u = progress(t, from, to);
      const pose = act(u);
      const [x = 0, y = 0, z = 0, pitch = 0, roll = 0, twist = 0] = pose.hips ?? [];
      const turned = flip ? 360 * smooth(progress(u, start + 0.05, 0.92)) : 0;
      const sign = flip === 'back' ? -1 : 1;
      // 压低的是离地之后的样子，起跳和落地都踩在地上。
      return { ...pose, hips: [x, y, z, pitch + sign * turned, roll, twist] };
    },
    weight: (t) => smooth(progress(t, from, from + 0.12)),
  };
}
function flying({ time, options }: ActionOf<'fly'>): Acting {
  const [from, to] = time;
  const flung: Partly = {
    hips: [0, 0.7, 0, -48, 0, 0],
    torso: [38, 0, 0],
    head: [18, 0, 0],
    leftLeg: [0.42, -0.6, -0.14, 0.6, 0.2, -0.16, 10, 1],
    rightLeg: [0.5, -0.5, 0.14, 0.7, 0.3, 0.16, 10, 1],
    leftArm: hand([0.42, 0.12, -0.24]),
    rightArm: hand([0.46, 0.02, 0.26]),
    weapon: pointing(30, 40),
  };
  const act = keyed([
    [0, { ...flung, hips: [0, 0.86, 0, -8, 0, 0] }],
    [0.2, flung],
    [0.62, { ...flung, hips: [-0.4, 0.5, 0, -72, 0, 0] }],
    [0.8, lying('back', 0.97)],
    [1, lying('back', 1)],
  ]);
  return {
    time,
    groups: GROUPS,
    at(t) {
      const u = progress(t, from, to);
      const pose = act(u);
      const [x = 0, y = 0, z = 0, pitch = 0, roll = 0, twist = 0] = pose.hips ?? [];
      const spin = -360 * options.spin * smooth(progress(u, 0.05, 0.78));
      return { ...pose, hips: [x, y, z, pitch + spin, roll, twist] };
    },
    weight: (t) => smooth(progress(t, from, from + 0.1)),
  };
}

function taking({ time, options }: ActionOf<'hit'>): Acting {
  const [from, to] = time;
  const sign = options.from === 'front' ? -1 : 1;
  const { amount } = options;
  const back = {
    torso: [sign * 34 * amount, 6 * amount, 14 * amount],
    head: [sign * 22 * amount, 12, 0],
  };
  const act = keyed([
    [0, { torso: STAND.torso, head: STAND.head }],
    [0.25, back],
    [0.55, { torso: [sign * 20 * amount, 3, 8], head: [sign * -10 * amount, 4, 0] }],
    [1, { torso: [0, 0, 0], head: [0, 0, 0] }],
  ]);
  return {
    time,
    groups: ['torso', 'head'],
    at: (t) => act(progress(t, from, to)),
    weight: (t) => smooth(progress(t, from, from + 0.06)),
  };
}

// ---- 指、伸手、递、扔 ----

const stretch = (toward: Vec, most: number, shoulder: number): number[] => {
  const from: Vec = [0, 0, shoulder];
  const line: Vec = [toward[0], toward[1], toward[2] - shoulder];
  const far = Math.hypot(...line);
  const [x, y, z] = scale(normalize(line, [1, 0, 0]), Math.min(most, far));
  const at: Vec = [from[0] + x, from[1] + y, from[2] + z];
  return hand(at, [at[0] * 0.5, at[1] * 0.5 - 0.3, shoulder * 1.8]);
};
const reaching = (
  time: ActionOf<'reach'>['time'],
  to: Target,
  hands: readonly ('leftArm' | 'rightArm')[],
  most: number,
): Acting => ({
  time,
  groups: hands,
  at(_, moment) {
    const goal = moment.inReach(to);
    return Object.fromEntries(
      hands.map((group) => [
        group,
        stretch(
          [goal[0], goal[1], goal[2] + (group === 'rightArm' ? 0.07 : -0.07) * (hands.length - 1)],
          most,
          group === 'rightArm' ? BODY.shoulderWidth : -BODY.shoulderWidth,
        ),
      ]),
    );
  },
});
/** 扔东西：先往后引，再甩出去。 */
function throwing({ time }: ActionOf<'throw'>): Acting {
  const [from, to] = time;
  const act = keyed([
    [0, { torso: [0, 0, -10], rightArm: hand([0.2, -0.1, 0.24]) }],
    [0.2, { torso: [-10, 0, -34], rightArm: hand([-0.22, 0.26, 0.34], [-0.1, 0, 0.5]) }],
    [THROW_AT, { torso: [18, 0, 24], rightArm: hand([0.5, 0.2, 0.1], [0.24, 0.1, 0.34]) }],
    [0.6, { torso: [22, 0, 28], rightArm: hand([0.36, -0.3, -0.06]) }],
    [1, { torso: [0, 0, 0], rightArm: STAND.rightArm }],
  ]);
  return { time, groups: ['torso', 'rightArm'], at: (t) => act(progress(t, from, to)) };
}
/** 扔出手是在几成的时候。 */
export const THROW_AT = 0.36;

function posing({ time, options }: ActionOf<'pose'>): Acting {
  const [from, to] = time;
  const poses = options.joints.map(fromJoints);
  const [first = {}] = poses;
  const groups = GROUPS.filter((group) => poses.some((pose) => pose[group]));
  const at = (t: number): Partly => {
    const place = progress(t, from, to) * (poses.length - 1);
    const index = Math.min(poses.length - 1, Math.floor(place));
    const [before, after] = [poses[index] ?? first, poses[index + 1] ?? poses[index] ?? first];
    return only(blend({ ...STAND, ...before }, after, place - index), groups);
  };
  // 只写了一个样子的，用整段时间慢慢换过去。
  return { time, groups, at, ...(poses.length === 1 ? { weight: gradually(time) } : {}) };
}

/** 站在原地转一圈的挥法，身子转多少度。 */
export function spinOf(action: Action, t: number): number {
  if (action.do !== 'swing' || action.options.style !== 'spin') return 0;
  return 360 * smooth(progress(t, ...action.time));
}

/** 会移动的动作另外算，见 people.ts。chained 是起跳之前正在跑，low 是本来就跪着、蹲着。 */
export function act(
  action: Action,
  { chained, low }: { chained: boolean; low: boolean },
): Acting | null {
  const { time } = action;
  switch (action.do) {
    case 'walk':
    case 'run':
    case 'sneak':
    case 'turn':
    case 'look':
    case 'drop':
      return null;
    case 'jump':
      return jumping(action, chained);
    case 'fly':
      return flying(action);
    case 'hit':
      return taking(action);
    case 'crouch':
      return staying(time, CROUCH(action.options.depth), [...LEGS, 'torso']);
    case 'kneel':
      return staying(time, action.options.both ? KNEEL_BOTH : KNEEL_ONE, [...LEGS, 'torso']);
    case 'sit':
      return staying(time, SIT(action.options.height), [...LEGS, 'torso', 'leftArm', 'rightArm']);
    case 'stand':
      return standing(time);
    case 'fall': {
      const { to } = action.options;
      const groups = GROUPS.filter((group) => group !== 'weapon');
      // 越倒越快。跪着的直接扑下去，不先站起来。
      const fallen = (t: number) => progress(t, ...time) ** 1.8;
      if (low) return { time, groups, at: () => lying(to, 1), weight: fallen };
      return { time, groups, at: (t) => lying(to, fallen(t)) };
    }
    case 'punch':
      return punching(action);
    case 'kick':
      return kicking(action);
    case 'swing':
      return swinging(action);
    case 'block':
      return blocking(action);
    case 'point':
      return reaching(
        time,
        action.options.to,
        [action.options.hand === 'right' ? 'rightArm' : 'leftArm'],
        0.54,
      );
    case 'reach':
      return reaching(
        time,
        action.options.to,
        action.options.hands === 2 ? ['leftArm', 'rightArm'] : ['rightArm'],
        0.54,
      );
    case 'give':
      return {
        ...reaching(time, { person: action.options.to, part: 'chest' }, ['rightArm'], 0.5),
        weight: handingOver(time),
      };
    case 'take':
      return {
        ...reaching(time, { item: action.options.item }, ['rightArm'], 0.55),
        weight: handingOver(time),
      };
    case 'throw':
      return throwing(action);
    case 'pose':
      return posing(action);
  }
}
/** 伸过去，中间那一刻到，再收回来。 */
const handingOver =
  ([from, to]: readonly [number, number]) =>
  (t: number) => {
    const middle = (from + to) / 2;
    return smooth(progress(t, from, middle - 0.05)) * (1 - smooth(progress(t, middle + 0.1, to)));
  };
function staying(time: ActionOf<'kneel'>['time'], pose: Partly, groups: readonly Group[]): Acting {
  return { time, groups, at: () => only(pose, groups), weight: gradually(time) };
}
/** 从躺着、跪着站起来，中间先蹲着。 */
function standing(time: ActionOf<'stand'>['time']): Acting {
  const [from, to] = time;
  const crouched: Pose = { ...STAND, ...CROUCH(0.8) };
  return {
    time,
    groups: GROUPS,
    at: (t) => blend(crouched, STAND, smooth(progress(t, mix(from, to, 0.45), to))),
    weight: (t) => smooth(progress(t, from, mix(from, to, 0.55))),
  };
}
export const weightOf = (acting: Acting, t: number): number =>
  (acting.weight ?? quickly(acting.time))(t);
