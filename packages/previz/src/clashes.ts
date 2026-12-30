import { SWING_TOP } from './acting.ts';
import { apart, mix, progress, toWorld, type Vec } from './math.ts';
import type { Figure } from './people.ts';
import { BODY } from './pose.ts';
import { type Action, type ActionName, type ActionOf, FPS, type Scene } from './vocabulary.ts';

/** 找碰到的那一刻时，一次走几成。一米八的棍子，头上一次走几厘米，不会跳过去。 */
const STEP = 0.01;
/** 兵器有多粗。 */
const THICK = 0.03;
/** 挡完之后，这么久以内还算挡着。 */
const STILL = 0.5;

/** 胳膊去做这些之后，兵器就不再顶着对方。 */
const ARMS_BUSY: readonly ActionName[] = [
  ...(['swing', 'block', 'punch', 'point', 'reach', 'give', 'take', 'throw', 'drop'] as const),
  ...(['pose', 'sit', 'fall', 'fly', 'stand'] as const),
];

type Swing = ActionOf<'swing'>;
type Line = readonly [Vec, Vec];

/**
 * 兵器碰到人：写了 against 的，挥到碰着就停在那里，对方往下沉，它也跟着往下压。没有写的不拦，从挡着的人身上穿过去时提醒。
 */
export function createClashes(
  { people, actions }: Pick<Scene, 'people' | 'actions'>,
  weaponOf: (person: number, t: number, figure: Figure) => Line,
) {
  const swings = (actions.filter((action) => action.do === 'swing') as Swing[]).toSorted(
    (a, b) => a.time[0] - b.time[0],
  );
  const blocks = actions.filter((action) => action.do === 'block');
  /** 写了 against 的，最近的时候差多远。 */
  const nearest = new Map<Swing, number>();
  const through = new Map<Swing, number>();
  const swingOf = (person: number, t: number) =>
    swings.findLast(({ by, time }) => by === person && time[0] <= t);
  const isOver = ({ by, time }: Swing, t: number) =>
    actions.some(
      (other) =>
        other.by === by &&
        ARMS_BUSY.includes(other.do) &&
        other.time[0] > time[0] &&
        other.time[0] <= t,
    );
  const isBlocking = (person: number, t: number) =>
    blocks.some(({ by, time }) => by === person && time[0] <= t && t <= time[1] + STILL);

  /** 兵器离那个人，和他手里的东西，还差多远。碰到了是 0 或负的。 */
  function gapOf(t: number, own: number, figure: Figure, other: number, target: Figure): number {
    const weapon = weaponOf(own, t, figure);
    return Math.min(
      ...linesOf(target, weaponOf(other, t, target)).map(
        ([line, thick]) => apart(weapon, line) - thick - THICK,
      ),
    );
  }

  /** 改 figures 里碰到了的人。again 照着停在几成再算一遍他的样子。 */
  function stopAt(
    t: number,
    figures: Figure[],
    again: (person: number, swing: Action, at: number) => Figure,
  ) {
    for (const [person, natural] of figures.entries()) {
      const swing = swingOf(person, t);
      if (!swing || isOver(swing, t)) continue;
      const { against } = swing.options;
      const now = progress(t, ...swing.time);
      if (now <= SWING_TOP) continue;
      if (against === null) {
        for (const [other, target] of figures.entries()) {
          if (other === person || through.has(swing) || now >= 1 || !isBlocking(other, t)) continue;
          if (gapOf(t, person, natural, other, target) < -THICK) through.set(swing, other);
        }
        continue;
      }
      const target = figures[against];
      if (!target || against === person) continue;
      const tryAt = (at: number) => {
        const figure = again(person, swing, at);
        return { figure, gap: gapOf(t, person, figure, against, target) };
      };
      let free = SWING_TOP;
      let found: Figure | null = null;
      for (let at = SWING_TOP; ; at = Math.min(now, at + STEP)) {
        const { figure, gap } = tryAt(at);
        // 打完之后对方自己撞上来的，不算这一下碰到了。
        if (t <= swing.time[1] + 1 / FPS) {
          nearest.set(swing, Math.min(gap, nearest.get(swing) ?? Number.POSITIVE_INFINITY));
        }
        if (gap <= 0) {
          let hit = at;
          for (let round = 0; round < 5; round += 1) {
            const middle = mix(free, hit, 0.5);
            if (tryAt(middle).gap <= 0) hit = middle;
            else free = middle;
          }
          found = tryAt(free).figure;
          break;
        }
        found = figure;
        free = at;
        if (at >= now) break;
      }
      if (found) figures[person] = found;
    }
  }

  function notes(): string[] {
    const nameOf = (person: number) => people[person]?.name ?? '';
    const missed = [...nearest].flatMap(([{ by, time, options }, gap]) =>
      gap > 0 && options.against !== null
        ? `${nameOf(by)}的 swing [${time}] 没有碰到${nameOf(options.against)}，最近还差 ${Math.max(0.1, gap).toFixed(1)} 米，站近一点或者换个挥法`
        : [],
    );
    const passed = [...through].map(
      ([{ by, time }, other]) =>
        `${nameOf(by)}的 swing [${time}] 从挡着的${nameOf(other)}身上穿过去了，要架住就加上 against`,
    );
    return [...missed, ...passed];
  }
  return { stopAt, notes };
}

/** 身上和手里会被碰到的地方，各有多粗。 */
function linesOf({ head, chest, hips, arms, size }: Figure, weapon: Line): [Line, number][] {
  return [
    [weapon, THICK],
    [[head.at, head.at], 0.12 * size],
    [[hips.at, toWorld(chest, [0, BODY.shoulders * size, 0])], 0.14 * size],
    ...[arms.leftArm, arms.rightArm].flatMap(({ shoulder, elbow, hand }): [Line, number][] => [
      [[shoulder, elbow], 0.05 * size],
      [[elbow, hand], 0.045 * size],
    ]),
  ];
}
