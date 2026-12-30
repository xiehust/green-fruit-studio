import { clamp, mix, progress } from './math.ts';
import { type Action, type Scene, type Target, VocabularyError } from './vocabulary.ts';

/** 地上的一个点：x 和 z。 */
export type Spot = readonly [number, number];

/** 会换地方的一个动作：从哪里走到哪里。 */
export interface Leg {
  action: Action;
  time: readonly [number, number];
  points: readonly Spot[];
  /** 走到每个点时一共走了多远。 */
  lengths: readonly number[];
  /** 起点和终点写明的高度。没有写的就贴着地面。 */
  heights: readonly [number | null, number | null];
  /** 前面、后面是不是接着走，接着的不停下来。 */
  chained: { before: boolean; after: boolean };
}
export const lengthOf = ({ lengths }: Leg) => lengths.at(-1) ?? 0;

const MOVES = ['walk', 'run', 'sneak', 'jump', 'fly'];
/** 隔这么久以内算接着走。 */
const CHAINED = 0.08;
/** 起步和停下各用多久。 */
const RAMP = 0.22;
/** 起跳之前先蹲一下，占几成。前面接着跑的不用。 */
const TAKE_OFF = 0.16;

/** 每个人走的路。走向另一个人的，要先知道他那时候在哪里，所以用到谁才算谁。 */
export function createRoutes({ people, actions, items }: Scene) {
  const routes = new Map<number, Leg[]>();
  const pending = new Set<number>();

  const legsOf = (person: number): Leg[] => {
    const known = routes.get(person);
    if (known) return known;
    if (pending.has(person)) {
      throw new VocabularyError(
        '两个人都写着走向对方，程序不知道在哪里碰面。请把其中一个的 to 写成 [x, z]',
      );
    }
    pending.add(person);
    const own = actions
      .filter(({ by, do: name }) => by === person && MOVES.includes(name))
      .toSorted((a, b) => a.time[0] - b.time[0]);
    const legs: Leg[] = [];
    const start = people[person]?.at ?? [0, null, 0];
    let spot: Spot = [start[0], start[2]];
    let height = start[1];
    for (const [index, action] of own.entries()) {
      const [before, after] = [own[index - 1], own[index + 1]];
      if (before && action.time[0] < before.time[1] - 0.001) {
        const name = people[person]?.name;
        throw new VocabularyError(
          `${name}的 ${before.do} [${before.time}] 和 ${action.do} [${action.time}] 重叠了，换地方的动作要一个接一个`,
        );
      }
      const leg = legOf(action, spot, height);
      legs.push({
        ...leg,
        action,
        time: action.time,
        chained: {
          before: before !== undefined && action.time[0] - before.time[1] < CHAINED,
          after: after !== undefined && after.time[0] - action.time[1] < CHAINED,
        },
      });
      spot = leg.points.at(-1) ?? spot;
      height = leg.heights[1];
    }
    pending.delete(person);
    routes.set(person, legs);
    return legs;
  };

  function legOf(
    action: Action,
    from: Spot,
    height: number | null,
  ): Pick<Leg, 'points' | 'lengths' | 'heights'> {
    let points: Spot[] = [from];
    let end: number | null = null;
    switch (action.do) {
      case 'walk':
      case 'run':
      case 'sneak': {
        const { to, via, gap } = action.options;
        const goal = spotOf(to, action.time[1]);
        const last = via.at(-1);
        const before: Spot = last ? [last[0], last[2]] : from;
        points = [
          from,
          ...via.map(([x, , z]): Spot => [x, z]),
          'point' in to ? goal : shortOf(before, goal, gap),
        ];
        if ('point' in to) end = to.point[1];
        if (via.length > 0) points = rounded(points);
        break;
      }
      case 'jump':
      case 'fly': {
        const { to } = action.options;
        if (to) {
          points = [from, [to[0], to[2]]];
          end = to[1];
        } else end = height;
        break;
      }
    }
    const lengths = [0];
    for (let index = 1; index < points.length; index += 1) {
      const [a, b] = [points[index - 1] ?? from, points[index] ?? from];
      lengths.push((lengths[index - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    return { points, lengths, heights: [height, end] };
  }

  /** 一个人这时候站在哪里。 */
  function spotAt(person: number, t: number): Spot {
    const start = people[person]?.at ?? [0, null, 0];
    let spot: Spot = [start[0], start[2]];
    for (const leg of legsOf(person)) {
      if (t < leg.time[0]) break;
      spot = along(leg, traveled(leg, t));
    }
    return spot;
  }

  /** 要走去、看着的地方，在地上是哪一点。 */
  function spotOf(target: Target, t: number): Spot {
    if ('point' in target) return [target.point[0], target.point[2]];
    if ('person' in target) return spotAt(target.person, t);
    if ('at' in target) return spotOf(target.at, t);
    if ('between' in target) {
      const [a, b] = target.between.map((one) => spotOf(one, t)) as [Spot, Spot];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    const item = items[target.item];
    if (item?.holder != null) return spotAt(item.holder, t);
    return [item?.at?.[0] ?? 0, item?.at?.[2] ?? 0];
  }

  return { legsOf, spotAt, spotOf };
}

/** 离他还有 gap 米的地方。已经更近的不动。 */
function shortOf(from: Spot, to: Spot, gap: number): Spot {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const part = far < 0.01 ? 0 : Math.max(0, far - gap) / far;
  return [mix(from[0], to[0], part), mix(from[1], to[1], part)];
}

/** 经过每一个点，拐弯的地方走成弧线。 */
function rounded(points: readonly Spot[]): Spot[] {
  const at = (index: number): Spot => points[clamp(index, 0, points.length - 1)] ?? [0, 0];
  const line: Spot[] = [at(0)];
  for (let index = 0; index < points.length - 1; index += 1) {
    const [a, b, c, d] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    for (let step = 1; step <= 12; step += 1) {
      const t = step / 12;
      const curve = (axis: 0 | 1) =>
        0.5 *
        (2 * b[axis] +
          (c[axis] - a[axis]) * t +
          (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
          (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      line.push([curve(0), curve(1)]);
    }
  }
  return line;
}

/** 走了多远。起步和停下时慢一点，前后接着走的不慢。 */
export function traveled(leg: Leg, t: number): number {
  const [from, to] = leg.time;
  const all = lengthOf(leg);
  if (leg.action.do === 'jump' || leg.action.do === 'fly') {
    return (
      all *
      progress(t, mix(from, to, leg.chained.before || leg.action.do === 'fly' ? 0 : TAKE_OFF), to)
    );
  }
  const span = to - from;
  const up = leg.chained.before ? 0 : Math.min(RAMP, span / 3);
  const down = leg.chained.after ? 0 : Math.min(RAMP, span / 3);
  const top = all / (span - up / 2 - down / 2);
  const now = clamp(t - from, 0, span);
  if (now < up) return (top * now * now) / (2 * up);
  if (now <= span - down) return top * (now - up / 2);
  const left = span - now;
  return all - (top * left * left) / (2 * down);
}
export function along({ points, lengths }: Leg, far: number): Spot {
  const index = Math.max(
    1,
    lengths.findIndex((one) => one >= far - 1e-9),
  );
  const [a, b] = [points[index - 1] ?? points[0], points[index] ?? points.at(-1)];
  if (!a || !b) return points[0] ?? [0, 0];
  const part = progress(far, lengths[index - 1] ?? 0, lengths[index] ?? 0);
  return [mix(a[0], b[0], part), mix(a[1], b[1], part)];
}
/** 走到这里时朝着哪边走，度，和人的朝向是同一种写法。没有动时为 null。 */
export function headingAt(leg: Leg, t: number): number | null {
  const all = lengthOf(leg);
  if (all < 0.05) return null;
  const far = clamp(traveled(leg, t), 0.02, all - 0.02);
  const [a, b] = [along(leg, far - 0.02), along(leg, far + 0.02)];
  return angleOf(b[0] - a[0], b[1] - a[1]);
}
export const angleOf = (x: number, z: number) => (Math.atan2(-z, x) * 180) / Math.PI;

/** 起跳或者被打飞时，离起点和终点的连线多高。 */
export function arcOf({ action, time, chained }: Leg, t: number): number {
  if (action.do !== 'jump' && action.do !== 'fly') return 0;
  const isFlung = action.do === 'fly';
  const start = isFlung || chained.before ? 0 : TAKE_OFF;
  // 被打飞的先落地，再滑一段。
  const u = progress(t, mix(...time, start), mix(...time, isFlung ? 0.78 : 1));
  return 4 * action.options.up * u * (1 - u);
}
