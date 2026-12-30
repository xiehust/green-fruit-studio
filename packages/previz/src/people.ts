import { type Acting, act, CARRY, GRIP, type Holding, spinOf, weightOf } from './acting.ts';
import { stepping } from './gait.ts';
import { groundAt } from './ground.ts';
import {
  add,
  angleBetween,
  bend,
  clamp,
  combine,
  type Frame,
  mix,
  normalize,
  progress,
  type Quat,
  rotate,
  scale,
  smooth,
  subtract,
  toLocal,
  toWorld,
  turnAbout,
  type Vec,
} from './math.ts';
import { BODY, blend, GROUPS, type Group, type Partly, type Pose, SIDE, STAND } from './pose.ts';
import {
  along,
  angleOf,
  arcOf,
  type createRoutes,
  headingAt,
  type Leg,
  lengthOf,
  type Spot,
  traveled,
} from './routes.ts';
import type {
  Action,
  ActionName,
  ActionOf,
  BodyPart,
  Direction,
  Scene,
  Target,
} from './vocabulary.ts';

/** 这一刻，身上每个关节在哪里。 */
export interface Figure {
  size: number;
  root: Frame;
  hips: Frame;
  chest: Frame;
  head: Frame;
  legs: Record<'leftLeg' | 'rightLeg', { hip: Vec; knee: Vec; ankle: Vec; toe: Vec }>;
  arms: Record<'leftArm' | 'rightArm', { shoulder: Vec; elbow: Vec; hand: Vec }>;
  /** 手里长的东西指着哪里。 */
  weapon: Vec;
}
type Routes = ReturnType<typeof createRoutes>;

const TURN_PER_SECOND = 900;
const LOW: readonly ActionName[] = ['crouch', 'kneel', 'sit'];
const turnUp = (angle: number): Quat => turnAbout([0, 1, 0], angle);
/** 往前倒 pitch 度，往右倒 roll 度，往左转 turn 度。 */
const tilted = (pitch: number, roll: number, turn: number): Quat =>
  combine(
    turnAbout([0, 1, 0], turn),
    combine(turnAbout([0, 0, -1], pitch), turnAbout([1, 0, 0], roll)),
  );

/** 一个动作里，和朝向有关的一件事。 */
type Facing = { from: number; to: number; way: Direction | { leg: Leg } };

/** 一个人从头到尾怎样动。要从第一帧开始一帧一帧地问，因为转身和踩在哪里要看前一帧。 */
export function createPerson(
  index: number,
  scene: Scene,
  routes: Routes,
  holdingAt: (person: number, t: number) => Holding,
) {
  const person = scene.people[index];
  if (!person) throw new Error('没有这个人');
  const size = person.height / BODY.height;
  const own = scene.actions
    .filter(({ by }) => by === index)
    .toSorted((a, b) => a.time[0] - b.time[0]);
  const legs = routes.legsOf(index);
  let low = false;
  const actings = own.flatMap((action): Acting[] => {
    const leg = legs.find((one) => one.action === action);
    if (leg && isStepping(leg)) {
      low = false;
      return [walking(leg)];
    }
    const acting = act(action, { chained: leg?.chained.before ?? false, low });
    if (acting?.groups.includes('hips')) low = LOW.includes(action.do);
    return acting ? [acting] : [];
  });
  const claims = actings.map((acting) => claimed(acting, actings));
  const looks = own.filter((action) => action.do === 'look') as ActionOf<'look'>[];
  const facings: Facing[] = [
    { from: -1, to: -1, way: person.face },
    ...own.flatMap((action): Facing[] => {
      const [from, to] = action.time;
      if (action.do === 'turn') return [{ from, to, way: action.options.to }];
      const leg = legs.find((one) => one.action === action);
      if (!leg || !isStepping(leg) || lengthOf(leg) < 0.05) return [];
      const { face } = (action as ActionOf<'walk'>).options;
      return [{ from, to: from, way: face ?? { leg } }];
    }),
  ];

  let yaw: number | null = null;
  let turning: { facing: Facing; start: number } | null = null;
  let height = person.at[1] ?? groundAt(scene.solids, person.at[0], person.at[2], 100);
  let climbing: { leg: Leg; start: number; end: number | null } | null = null;
  let last = 0;
  const stops = new Map<Action, number>();

  /** 走路时朝着哪边走，写成“前、右”。朝着走的方向时是 [1, 0]。 */
  function walking(leg: Leg): Acting {
    const { do: gait, time } = leg.action as ActionOf<'walk'>;
    const speed = lengthOf(leg) / (time[1] - time[0]) / size;
    const rest: Pose = STAND;
    return {
      time,
      groups: ['hips', 'leftLeg', 'rightLeg'],
      soft: ['torso', 'leftArm', 'rightArm', 'weapon'],
      at(t) {
        const heading = headingAt(leg, t) ?? 0;
        const apart = ((angleBetween(yaw ?? heading, heading) * Math.PI) / 180) as number;
        // 正在转身的时候，还是当成往前走，不然脚会横着迈。
        const turned = isFacingElsewhere(leg) ? apart : 0;
        const step = stepping(gait, traveled(leg, t) / size, speed, [
          Math.cos(turned),
          -Math.sin(turned),
        ]);
        const { weapon: _, ...stand } = rest;
        const settle = leg.chained.after ? 0 : smooth(progress(t, time[1] - 0.12, time[1] + 0.18));
        return settle === 0 ? step : blend({ ...rest, ...step }, stand, settle);
      },
      weight: (t) => smooth(progress(t, time[0] - 0.02, time[0] + 0.14)),
    };
  }

  function wantedYaw(way: Facing['way'], spot: Spot, t: number): number {
    if ('leg' in way) return headingAt(way.leg, t) ?? yaw ?? 0;
    if ('angle' in way) return way.angle;
    const goal = routes.spotOf(way.toward, t);
    const [x, z] = [goal[0] - spot[0], goal[1] - spot[1]];
    return Math.hypot(x, z) < 0.05 ? (yaw ?? 0) : angleOf(x, z);
  }

  function face(spot: Spot, t: number, seconds: number): number {
    const facing = facings.findLast(({ from }) => t >= from - 1e-6) ?? facings[0];
    if (!facing) return 0;
    const wanted = wantedYaw(facing.way, spot, t);
    if (yaw === null) {
      yaw = wanted;
      return yaw;
    }
    if (turning?.facing !== facing) turning = { facing, start: yaw };
    if (facing.to > facing.from && t <= facing.to) {
      // 写明从几秒转到几秒的，照着时间转。
      const { start } = turning;
      yaw = start + angleBetween(start, wanted) * smooth(progress(t, facing.from, facing.to));
      return yaw;
    }
    const step = angleBetween(yaw, wanted) * (1 - Math.exp(-seconds * 13));
    const most = TURN_PER_SECOND * seconds;
    yaw += clamp(step, -most, most);
    return yaw;
  }

  function climb(leg: Leg | null, spot: Spot, t: number): number {
    if (!leg) return height;
    const isFlying = !isStepping(leg);
    if (climbing?.leg !== leg) {
      const [from, to] = leg.heights;
      const [x, z] = leg.points.at(-1) ?? spot;
      const top = height + (isFlying ? 100 : 0);
      const end = to ?? (isFlying || from !== null ? groundAt(scene.solids, x, z, top) : null);
      climbing = { leg, start: height, end };
    }
    const { start, end } = climbing;
    if (end === null) {
      const next = groundAt(scene.solids, spot[0], spot[1], height);
      // 台阶一级一级的，身子不能跟着一格一格地跳。
      return mix(height, next, 0.45);
    }
    const all = lengthOf(leg);
    const part = all < 0.01 ? progress(t, ...leg.time) : traveled(leg, t) / all;
    return mix(start, end, part);
  }

  /** 站在哪里、朝着哪边、髋和上身的样子。胳膊要等大家都站好了再算，见 finish。 */
  function start(t: number) {
    const seconds = Math.max(0, t - last);
    last = t;
    const leg = legs.findLast(({ time }) => t >= time[0] - 1e-6) ?? null;
    const at = person?.at ?? [0, null, 0];
    const spot: Spot = leg ? along(leg, traveled(leg, t)) : [at[0], at[2]];
    height = climb(leg, spot, t);
    const spin = own.reduce((sum, action) => sum + spinOf(action, t), 0);
    const root: Frame = {
      at: [spot[0], height + (leg ? arcOf(leg, t) : 0), spot[1]],
      turn: turnUp(face(spot, t, seconds) + spin),
    };
    const pose = poseAt(t, null);
    return { root, spot, ...trunk(root, pose, size) };
  }

  function poseAt(t: number, reach: ((target: Target) => Vec) | null): Pose {
    const holding = holdingAt(index, t);
    const breath = Math.sin(t * 1.9 + index * 2) * 0.004;
    const [x = 0, y = 0, z = 0, ...turns] = STAND.hips;
    let pose: Pose = { ...STAND, ...CARRY[holding], hips: [x, y + breath, z, ...turns] };
    const moment = {
      inReach: reach ?? (() => [0.5, 0, 0] as Vec),
      holding,
      stopOf: (swing: Action) => stops.get(swing) ?? 1,
    };
    for (const [order, acting] of actings.entries()) {
      if (t < acting.time[0] - 0.02) continue;
      const weight = weightOf(acting, t);
      if (weight === 0) continue;
      const groups = claims[order];
      const partly = acting.at(t, moment);
      const kept: Partly = {};
      for (const group of GROUPS) {
        if (!groups?.has(group) || !partly[group]) continue;
        // 拿着东西走路，胳膊不跟着摆。
        const isCarried = acting.soft?.includes(group) && CARRY[holding][group];
        kept[group] = isCarried || partly[group];
      }
      pose = blend(pose, kept, weight);
    }
    return pose;
  }

  function finish(
    t: number,
    { root, chest, hips }: ReturnType<typeof start>,
    whereIs: (target: Target) => Vec,
  ): Figure {
    const inReach = (target: Target): Vec => {
      const local = scale(toLocal(chest, whereIs(target)), 1 / size);
      return [local[0], local[1] - BODY.shoulders, local[2]];
    };
    const pose = poseAt(t, inReach);
    const groundUnder = (x: number, z: number) =>
      clamp(groundAt(scene.solids, x, z, root.at[1]) - root.at[1], -0.5, 0.5);
    const isGrounded = legs.every((leg) => arcOf(leg, t) < 0.01);
    const legOf = (group: 'leftLeg' | 'rightLeg') => {
      const [ax = 0, ay = 0, az = 0, kx = 0, ky = 0, kz = 0, toe = 0, free = 0] = pose[group];
      const hip = toWorld(hips, [0, 0, SIDE[group] * BODY.hipWidth * size]);
      const place = (v: Vec): Vec => {
        const still = toWorld(root, scale(v, size));
        const turned = toWorld(hips, scale(v, size));
        return free === 0 ? still : add(scale(still, 1 - free), scale(turned, free));
      };
      let goal = place([ax, ay, az]);
      // 踩在台阶和坡上的脚，各踩各的高度。
      if (isGrounded && free < 0.5) goal = add(goal, [0, groundUnder(goal[0], goal[2]), 0]);
      const { joint, end } = bend(
        hip,
        goal,
        BODY.thigh * size,
        BODY.shin * size,
        place([kx, ky, kz]),
      );
      const shin = normalize(subtract(end, joint));
      const front = rotate(hips.turn, [1, 0, 0]);
      const square = normalize(
        subtract(front, scale(shin, front[0] * shin[0] + front[1] * shin[1] + front[2] * shin[2])),
        front,
      );
      const flat = rotate(combine(root.turn, turnAbout([0, 0, 1], toe)), [1, 0, 0]);
      const way = normalize(add(scale(flat, 1 - free), scale(square, free)), flat);
      return { hip, knee: joint, ankle: end, toe: add(end, scale(way, 0.15 * size)) };
    };
    const armOf = (group: 'leftArm' | 'rightArm', at: Vec, elbow: Vec) => {
      const lift = (v: Vec): Vec =>
        toWorld(chest, scale([v[0], v[1] + BODY.shoulders, v[2]], size));
      const shoulder = lift([0, 0, SIDE[group] * BODY.shoulderWidth]);
      const { joint, end } = bend(
        shoulder,
        lift(at),
        BODY.upperArm * size,
        BODY.forearm * size,
        lift(elbow),
      );
      return { shoulder, elbow: joint, hand: end };
    };
    const armBy = (group: 'leftArm' | 'rightArm') => {
      const [x = 0, y = 0, z = 0, ex = 0, ey = 0, ez = 0] = pose[group];
      return armOf(group, [x, y, z], [ex, ey, ez]);
    };
    const weapon = normalize(pose.weapon as unknown as Vec, [1, 0, 0]);
    // 两只手拿着的，左手总是握在右手后面。
    const leftArm = () => {
      if (holdingAt(index, t) !== 'two') return armBy('leftArm');
      const [x = 0, y = 0, z = 0] = pose.rightArm;
      return armOf('leftArm', subtract([x, y, z], scale(weapon, GRIP)), [-0.06, -0.4, -0.42]);
    };
    return {
      size,
      root,
      hips,
      chest,
      head: headOf(t, pose, chest, whereIs),
      legs: { leftLeg: legOf('leftLeg'), rightLeg: legOf('rightLeg') },
      arms: { leftArm: leftArm(), rightArm: armBy('rightArm') },
      weapon: rotate(chest.turn, weapon),
    };
  }

  /** 头平常跟着身子，写了 look 的转过去看，但转不过头。 */
  function headOf(t: number, pose: Pose, chest: Frame, whereIs: (target: Target) => Vec): Frame {
    const neck = toWorld(chest, [0, BODY.neck * size, 0]);
    let [nod = 0, turn = 0, tilt = 0] = pose.head;
    for (const { time, options } of looks) {
      if (t < time[0]) continue;
      const weight = smooth(progress(t, time[0], Math.min(time[1], time[0] + 0.35)));
      let goal = [0, 0];
      if (options.to) {
        const seen = headFirst(options.to);
        const local = toLocal({ at: neck, turn: chest.turn }, whereIs(seen));
        const flat = Math.hypot(local[0], local[2]);
        goal = [
          clamp((-Math.atan2(local[1] - BODY.head * size, flat) * 180) / Math.PI, -45, 50),
          clamp(angleOf(local[0], local[2]), -78, 78),
        ];
      }
      nod = mix(nod, goal[0] ?? 0, weight);
      turn = mix(turn, goal[1] ?? 0, weight);
      tilt = mix(tilt, 0, weight);
    }
    const turned = combine(chest.turn, tilted(nod, tilt, turn));
    return { at: add(neck, rotate(turned, [0, BODY.head * size, 0])), turn: turned };
  }

  /** 挥兵器停在几成，再算一遍这个人的样子。找碰到哪里时要试很多次，站的地方和朝向不变。 */
  function stopped(
    t: number,
    { root, spot }: ReturnType<typeof start>,
    swing: Action,
    at: number,
    whereIs: (target: Target) => Vec,
  ): Figure {
    stops.set(swing, at);
    return finish(t, { root, spot, ...trunk(root, poseAt(t, null), size) }, whereIs);
  }

  return { start, finish, stopped };
}

/** 看一个人就是看他的头。 */
const headFirst = (target: Target): Target =>
  'person' in target && target.part === 'chest' ? { ...target, part: 'head' } : target;

const isStepping = ({ action }: Leg) =>
  action.do === 'walk' || action.do === 'run' || action.do === 'sneak';
const isFacingElsewhere = ({ action }: Leg) =>
  isStepping({ action } as Leg) && (action as ActionOf<'walk'>).options.face !== null;

function trunk(root: Frame, pose: Pose, size: number) {
  const [x = 0, y = 0, z = 0, pitch = 0, roll = 0, twist = 0] = pose.hips;
  const [lean = 0, side = 0, turn = 0] = pose.torso;
  const hips: Frame = {
    at: toWorld(root, scale([x, y, z], size)),
    turn: combine(root.turn, tilted(pitch, roll, twist)),
  };
  const chest: Frame = {
    at: toWorld(hips, [0, BODY.waist * size, 0]),
    turn: combine(hips.turn, tilted(lean, side, turn)),
  };
  return { hips, chest };
}

/** 顺带管的那几组，同时已经有别的动作在管的，就让给它。 */
function claimed(acting: Acting, all: readonly Acting[]): ReadonlySet<Group> {
  const soft = (acting.soft ?? []).filter(
    (group) =>
      !all.some(
        (other) =>
          other !== acting &&
          other.groups.includes(group) &&
          other.time[0] <= acting.time[0] + 0.02 &&
          other.time[1] > acting.time[0] + 0.02,
      ),
  );
  return new Set([...acting.groups, ...soft]);
}

/** 身上的一处在哪里。 */
export function partOf({ chest, head, hips, root, arms, size }: Figure, part: BodyPart): Vec {
  switch (part) {
    case 'head':
      return head.at;
    case 'hips':
      return hips.at;
    case 'feet':
      return root.at;
    case 'leftHand':
      return arms.leftArm.hand;
    case 'rightHand':
      return arms.rightArm.hand;
    case 'chest':
      return toWorld(chest, [0, BODY.shoulders * 0.7 * size, 0]);
  }
}
