import { GRIP, type Holding, THROW_AT } from './acting.ts';
import { groundAt } from './ground.ts';
import {
  add,
  type Frame,
  mix,
  mixVec,
  normalize,
  pointUpTo,
  progress,
  type Quat,
  scale,
  smooth,
  subtract,
  type Vec,
} from './math.ts';
import type { Figure } from './people.ts';
import { type Action, type Item, type Scene, type Target, VocabularyError } from './vocabulary.ts';

export const ITEM_SIZES: Record<Item['kind'], number> = {
  staff: 1.8,
  blade: 0.95,
  stick: 0.6,
  jar: 0.3,
  ball: 0.22,
  box: 0.35,
};
const LONG: readonly Item['kind'][] = ['staff', 'blade', 'stick'];
const isLong = ({ kind }: Item) => LONG.includes(kind);
export const sizeOf = ({ kind, size }: Item) => size ?? ITEM_SIZES[kind];

/** 从 at 这一刻起，在谁手里，或者飞着、放着。 */
type Phase =
  | { at: number; held: { person: number; hand: 'right' | 'left'; hands: 1 | 2 } }
  | { at: number; resting: Vec | null }
  | { at: number; until: number; toward: Target; up: number };

/** 从一只手换到另一只手用多久。 */
const SWAP = 0.16;
/** 掉到地上用多久。 */
const FALL = 0.45;

/** 每件东西什么时候在谁手里。 */
export function createItems(scene: Scene) {
  const { items, actions, people, solids } = scene;
  const phases: Phase[][] = items.map(({ holder, hand, hands, at }) => [
    holder === null
      ? {
          at: 0,
          resting: at ? [at[0], at[1] ?? groundAt(solids, at[0], at[2], 100), at[2]] : [0, 0, 0],
        }
      : { at: 0, held: { person: holder, hand, hands } },
  ]);
  /** 接的人也要伸手，不用 agent 另外写。 */
  const receiving: Action[] = [];

  const heldBy = (person: number, t: number): number | null => {
    for (const [index, list] of phases.entries()) {
      const now = list.findLast(({ at }) => at <= t + 1e-6);
      if (now && 'held' in now && now.held.person === person) return index;
    }
    return null;
  };
  const handling = actions
    .filter((action) => ['give', 'take', 'throw', 'drop'].includes(action.do))
    .toSorted((a, b) => a.time[0] - b.time[0]);
  for (const action of handling) {
    const [from, to] = action.time;
    const middle = (from + to) / 2;
    const own = (given: number | null): number => {
      const index = given ?? heldBy(action.by, from);
      if (index !== null) return index;
      const name = people[action.by]?.name;
      throw new VocabularyError(`${name}的 ${action.do} [${action.time}]：这时候他手里没有东西`);
    };
    if (action.do === 'take') {
      const held = { person: action.by, hand: 'right', hands: 1 } as const;
      phases[action.options.item]?.push({ at: middle, held });
    } else if (action.do === 'give') {
      const item = own(action.options.item);
      phases[item]?.push({
        at: middle,
        held: { person: action.options.to, hand: 'right', hands: 1 },
      });
      receiving.push({ by: action.options.to, do: 'take', time: action.time, options: { item } });
    } else if (action.do === 'throw') {
      const item = own(action.options.item);
      const at = mix(from, to, THROW_AT);
      phases[item]?.push({ at, until: to, toward: action.options.to, up: action.options.up });
      const { to: target } = action.options;
      if ('person' in target) {
        phases[item]?.push({ at: to, held: { person: target.person, hand: 'right', hands: 1 } });
        const time = [Math.max(from, to - 0.5), to + 0.4] as const;
        receiving.push({ by: target.person, do: 'take', time: [...time], options: { item } });
      } else phases[item]?.push({ at: to, resting: null });
    } else if (action.do === 'drop') {
      phases[own(action.options.item)]?.push({ at: from, resting: null });
    }
  }
  for (const list of phases) list.sort((a, b) => a.at - b.at);

  const holdingAt = (person: number, t: number): Holding => {
    const index = heldBy(person, t);
    const item = index === null ? undefined : items[index];
    const now = index === null ? undefined : phases[index]?.findLast(({ at }) => at <= t + 1e-6);
    if (!item || !now || !('held' in now)) return 'none';
    const two = now.held.hands === 2;
    if (isLong(item)) return two ? 'two' : 'one';
    return two ? 'armful' : 'round';
  };

  /** 每件东西前一刻在哪里：扔出去、掉下去的从那里开始。 */
  const before: (Frame | null)[] = items.map(() => null);
  const released = new Map<Phase, Frame>();

  /** 这一刻每件东西在哪里。要一帧一帧地问。 */
  function framesAt(
    t: number,
    figures: readonly Figure[],
    whereIs: (target: Target) => Vec,
  ): Frame[] {
    return items.map((item, index) => {
      const list = phases[index] ?? [];
      const at = list.findLastIndex((phase) => phase.at <= t + 1e-6);
      const now = list[at] ?? list[0];
      if (!now) throw new Error('这件东西没有放在哪里');
      if (!released.has(now)) {
        released.set(now, before[index] ?? { at: [0, 0, 0], turn: [0, 0, 0, 1] });
      }
      const from = released.get(now) as Frame;
      const frame = frameIn(now, item, from, t, figures, whereIs);
      const part = at > 0 && 'held' in now ? smooth(progress(t, now.at, now.at + SWAP)) : 1;
      const placed = part < 1 ? { at: mixVec(from.at, frame.at, part), turn: frame.turn } : frame;
      before[index] = placed;
      return placed;
    });
  }

  function frameIn(
    phase: Phase,
    item: Item,
    from: Frame,
    t: number,
    figures: readonly Figure[],
    whereIs: (target: Target) => Vec,
  ): Frame {
    const size = sizeOf(item);
    if ('held' in phase) {
      const figure = figures[phase.held.person];
      return figure ? inHand(item, size, phase.held, figure) : from;
    }
    if ('toward' in phase) {
      const u = progress(t, phase.at, phase.until);
      const goal = whereIs(phase.toward);
      const [x, y, z] = mixVec(from.at, goal, u);
      const spin = pointUpTo(normalize([Math.cos(u * 14), Math.sin(u * 14), 0]));
      return { at: [x, y + 4 * phase.up * u * (1 - u), z], turn: isLong(item) ? spin : from.turn };
    }
    if (phase.resting) return { at: lifted(item, size, phase.resting), turn: lyingTurn(item) };
    // 落到脚下的地上。
    const [x, y, z] = from.at;
    const floor = lifted(item, size, [x, groundAt(solids, x, z, y), z]);
    const u = progress(t, phase.at, phase.at + FALL);
    return { at: [x, mix(y, floor[1], u * u), z], turn: u < 0.5 ? from.turn : lyingTurn(item) };
  }
  /** 这个人手里长的东西从哪一头到哪一头。没有拿着长的就是空着的那只小臂。 */
  function weaponOf(person: number, t: number, figure: Figure): readonly [Vec, Vec] {
    const index = heldBy(person, t);
    const item = index === null ? undefined : items[index];
    const now = index === null ? undefined : phases[index]?.findLast(({ at }) => at <= t + 1e-6);
    if (!item || !isLong(item) || !now || !('held' in now)) {
      const { elbow, hand } = figure.arms.rightArm;
      return [elbow, hand];
    }
    const half = scale(figure.weapon, sizeOf(item) / 2);
    const { at } = inHand(item, sizeOf(item), now.held, figure);
    return [subtract(at, half), add(at, half)];
  }
  return { holdingAt, framesAt, receiving, weaponOf };
}

/** 长的平放在地上，别的立着。 */
const lyingTurn = (item: Item): Quat => (isLong(item) ? pointUpTo([1, 0, 0]) : [0, 0, 0, 1]);
const lifted = (item: Item, size: number, [x, y, z]: Vec): Vec => [
  x,
  y + (isLong(item) ? 0.03 : size / 2),
  z,
];

function inHand(
  item: Item,
  size: number,
  { hand, hands }: { hand: 'right' | 'left'; hands: 1 | 2 },
  figure: Figure,
): Frame {
  const own = figure.arms[hand === 'right' ? 'rightArm' : 'leftArm'];
  if (isLong(item)) {
    // 棍子握在靠后的地方，刀和短棒握在一头。
    const behind =
      item.kind !== 'staff' ? 0.07 : hands === 2 ? GRIP * figure.size + size * 0.12 : size * 0.38;
    return {
      at: add(own.hand, scale(figure.weapon, size / 2 - Math.min(behind, size * 0.9))),
      turn: pointUpTo(figure.weapon),
    };
  }
  const other = figure.arms[hand === 'right' ? 'leftArm' : 'rightArm'];
  if (hands === 2) return { at: mixVec(own.hand, other.hand, 0.5), turn: figure.chest.turn };
  const way = normalize(subtract(own.hand, own.elbow));
  return { at: add(own.hand, scale(way, size * 0.45)), turn: figure.root.turn };
}
