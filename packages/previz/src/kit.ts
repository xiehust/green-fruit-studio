import {
  ACTION_NAMES,
  type ActionName,
  BODY_PARTS,
  CAMERA_OPTIONS,
  colorFor,
  FPS,
  LIMITS,
  readersFor,
  readJoints,
  type ShotSpan,
  VocabularyError,
} from './vocabulary.ts';

/*
 * 在隔离的解释器里给 agent 用的那一套词。每写一句就读一句，写错了当场报错，所以报得出是第几行。这里只把写的记下来，不算
 * 位置，也不画；交出去的外面还要再读一遍，所以 agent 改了这里的东西也没有用。
 */

type Given = Record<string, unknown>;
const isGiven = (value: unknown): value is Given =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
function requireOptions(value: unknown, where: string): Given {
  if (value === undefined) return {};
  if (isGiven(value) && !('ref' in value)) return value;
  throw new VocabularyError(`${where}：选项要写成 { … }`);
}
/** 同一份代码每次都要一样，所以随机数也用固定的。 */
function seededRandom() {
  let state = 7;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/** 装好全部的词，返回一个函数，最后用它取出写了什么。 */
export function install(
  target: Record<string, unknown>,
  { duration, shots }: { duration: number; shots: readonly ShotSpan[] },
): () => unknown {
  const read = readersFor(duration);
  const scene = {
    people: [] as unknown[],
    items: [] as unknown[],
    solids: [] as unknown[],
    solidMoves: [] as unknown[],
    actions: [] as unknown[],
    takes: [] as { shot: number; start: unknown; moves: unknown[]; shakes: unknown[] }[],
    beats: [] as unknown[],
  };
  const random = seededRandom();
  const put = (list: unknown[], one: unknown, max: number, what: string): number => {
    if (list.length >= max) throw new VocabularyError(`${what}最多 ${max} 个`);
    return list.push(one) - 1;
  };

  // ---- 人 ----

  class Item {
    ref: { item: number };
    constructor(given: Given) {
      const item = read.item(given, '手里的东西');
      this.ref = { item: put(scene.items, item, LIMITS.items, '东西') };
    }
  }
  class Person {
    ref: { person: number; part?: string };
    constructor(name: unknown, options: unknown) {
      const given = { color: colorFor(scene.people.length), ...requireOptions(options, 'person') };
      const person = read.person({ ...given, name }, `person ${String(name)}`);
      this.ref = { person: put(scene.people, person, LIMITS.people, '人') };
    }
    hold(kind: unknown, options?: unknown) {
      const given = requireOptions(options, 'hold');
      return new Item({ ...given, kind, holder: this.ref.person });
    }
    pose(time: unknown, joints: unknown) {
      return this.act('pose', time, { joints: sample(time, joints) });
    }
    act(name: ActionName, time: unknown, options: Given) {
      const action = read.action({ by: this.ref.person, do: name, time, options }, name);
      put(scene.actions, action, LIMITS.actions, '动作');
      return this;
    }
  }
  /** 身上的哪里，例如 wukong.head。 */
  for (const part of BODY_PARTS) {
    Object.defineProperty(Person.prototype, part, {
      get(this: Person) {
        return { ref: { ...this.ref, part } };
      },
    });
  }
  /** 第一个参数是时间，第二个可以直接写最要紧的那一项，例如 walk([0, 2], [3, 0])。 */
  const SHORT: Partial<Record<ActionName, string>> = {
    walk: 'to',
    run: 'to',
    sneak: 'to',
    jump: 'to',
    turn: 'to',
    look: 'to',
    fly: 'to',
    point: 'to',
    reach: 'to',
    give: 'to',
    throw: 'to',
    take: 'item',
    swing: 'style',
    punch: 'style',
  };
  for (const name of ACTION_NAMES) {
    if (name === 'pose') continue;
    const main = SHORT[name];
    Object.defineProperty(Person.prototype, name, {
      value(this: Person, time: unknown, first?: unknown, more?: unknown) {
        const isShort = first !== undefined && (!isGiven(first) || 'ref' in first);
        if (isShort && !main) {
          throw new VocabularyError(`${name}：选项要写成 { … }`);
        }
        const options = isShort
          ? { ...requireOptions(more, name), [main as string]: first }
          : requireOptions(first, name);
        return this.act(name, time, withPlainRefs(name, options));
      },
    });
  }
  /** 递给谁、拿哪一件，只留编号。 */
  function withPlainRefs(name: ActionName, options: Given): Given {
    const refOf = (value: unknown) =>
      isGiven(value) && 'ref' in value ? (value.ref as { person?: number; item?: number }) : null;
    const plain = { ...options };
    if (name === 'give' && refOf(plain.to)) plain.to = refOf(plain.to)?.person;
    if (name === 'swing' && refOf(plain.against)) plain.against = refOf(plain.against)?.person;
    if ('item' in plain && refOf(plain.item)) plain.item = refOf(plain.item)?.item;
    return plain;
  }
  /** 给的是函数，就每一帧问一次。u 从 0 到 1，t 是第几秒。 */
  function sample(time: unknown, joints: unknown): unknown[] {
    if (typeof joints !== 'function') return Array.isArray(joints) ? joints : [joints];
    if (!Array.isArray(time)) throw new VocabularyError('pose：先写从第几秒到第几秒，例如 [0, 2]');
    const [from, to] = time as [number, number];
    const steps = Math.min(FPS * 30, Math.max(1, Math.round((to - from) * FPS)));
    return Array.from({ length: steps + 1 }, (_, index) => {
      const u = index / steps;
      return readJoints(joints(u, from + (to - from) * u), 'pose');
    });
  }

  // ---- 场景 ----

  class Solid {
    index: number;
    constructor(given: Given, where: string) {
      const solid = read.solid(given, where);
      this.index = put(scene.solids, solid, LIMITS.solids, '场景');
    }
    move(time: unknown, options: unknown) {
      const given = Array.isArray(options) ? { to: options } : requireOptions(options, 'move');
      const move = read.solidMove({ ...given, solid: this.index, time }, 'move');
      put(scene.solidMoves, move, LIMITS.moves, '场景的移动');
      return this;
    }
  }
  const numberOr = (value: unknown, fallback: number) =>
    value === undefined ? fallback : (value as number);
  /** 只能写这几项，写错名字要说出来。 */
  function options(value: unknown, where: string, allowed: readonly string[]): Given {
    const given = requireOptions(value, where);
    for (const name of Object.keys(given)) {
      if (!allowed.includes(name)) {
        throw new VocabularyError(`${where}：没有 ${name} 这一项，可以写 ${allowed.join('、')}`);
      }
    }
    return given;
  }
  const xz = (value: unknown, where: string): [number, number, number] => {
    if (!Array.isArray(value) || value.length < 2 || value.some((one) => typeof one !== 'number')) {
      throw new VocabularyError(`${where}：地方要写 [x, z] 或 [x, 高度, z]`);
    }
    return value.length === 2 ? [value[0], 0, value[1]] : [value[0], value[1], value[2]];
  };

  const world = {
    person: (name: unknown, given?: unknown) => new Person(name, given),
    item: (kind: unknown, given?: unknown) =>
      new Item({ ...options(given, 'item', ['at', 'size', 'color']), kind }),

    box(at: unknown, given?: unknown) {
      const own = options(given, 'box', ['size', 'turn', 'color', 'floor']);
      const to = own.size ?? [1, 1, 1];
      const { turn = 0, color = 'grey', floor = true } = own;
      return new Solid(
        { shape: 'box', at: xz(at, 'box'), to, width: 1, turn, color, floor },
        'box',
      );
    },
    wall(from: unknown, to: unknown, given?: unknown) {
      const own = options(given, 'wall', ['height', 'thick', 'color']);
      const [a, b] = [xz(from, 'wall'), xz(to, 'wall')];
      const size = [Math.hypot(b[0] - a[0], b[2] - a[2]), own.height ?? 3, own.thick ?? 0.2];
      const at = [(a[0] + b[0]) / 2, a[1], (a[2] + b[2]) / 2];
      const turn = (Math.atan2(a[2] - b[2], b[0] - a[0]) * 180) / Math.PI;
      const { color = 'grey' } = own;
      return new Solid({ shape: 'box', at, to: size, width: 1, turn, color, floor: false }, 'wall');
    },
    slope(from: unknown, to: unknown, given?: unknown) {
      const { width = 3, color = 'grey' } = options(given, 'slope', ['width', 'color']);
      const ends = { at: xz(from, 'slope'), to: xz(to, 'slope') };
      return new Solid({ shape: 'slope', ...ends, width, turn: 0, color, floor: true }, 'slope');
    },
    stairs(from: unknown, to: unknown, given?: unknown) {
      const own = options(given, 'stairs', ['width', 'steps', 'color']);
      const [a, b] = [xz(from, 'stairs'), xz(to, 'stairs')];
      const rise = b[1] - a[1];
      const steps = Math.min(
        40,
        Math.max(1, numberOr(own.steps, Math.round(Math.abs(rise) / 0.18))),
      );
      const run = Math.hypot(b[0] - a[0], b[2] - a[2]) / steps;
      const turn = (Math.atan2(a[2] - b[2], b[0] - a[0]) * 180) / Math.PI;
      const { width = 3, color = 'grey' } = own;
      for (let step = 0; step < steps; step += 1) {
        const middle = (step + 0.5) / steps;
        const height = a[1] + (rise * (step + (rise > 0 ? 1 : 0))) / steps;
        const at = [a[0] + (b[0] - a[0]) * middle, 0, a[2] + (b[2] - a[2]) * middle];
        const size = [run, Math.max(0.02, height), width];
        new Solid({ shape: 'box', at, to: size, width: 1, turn, color, floor: true }, 'stairs');
      }
    },
    rock(at: unknown, given?: unknown) {
      const own = options(given, 'rock', ['size', 'turn', 'color']);
      const size = own.size ?? 1;
      const to = typeof size === 'number' ? [size, size * 0.7, size] : size;
      const { turn = Math.round(random() * 360), color = 'grey' } = own;
      return new Solid(
        { shape: 'rock', at: xz(at, 'rock'), to, width: 1, turn, color, floor: false },
        'rock',
      );
    },
    /** 在两个角围成的一块地上撒几块石头，当背景。 */
    rocks(from: unknown, to: unknown, given?: unknown) {
      const own = options(given, 'rocks', ['count', 'height', 'color']);
      const [a, b] = [xz(from, 'rocks'), xz(to, 'rocks')];
      const count = Math.min(40, numberOr(own.count, 8));
      const [low, high] = Array.isArray(own.height)
        ? (own.height as [number, number])
        : [numberOr(own.height, 2) * 0.7, numberOr(own.height, 2) * 1.2];
      const { color = 'grey' } = own;
      for (let index = 0; index < count; index += 1) {
        const x = a[0] + (b[0] - a[0]) * ((index + 0.5) / count);
        const z = a[2] + (b[2] - a[2]) * random();
        const height = low + (high - low) * random();
        const wide = Math.max(1, height * (0.6 + random() * 0.4));
        const size = [wide, height, wide * (0.7 + random() * 0.5)];
        world.rock([x, z], { size, color });
      }
    },
    tree(at: unknown, given?: unknown) {
      const { height = 4, color = 'dark' } = options(given, 'tree', ['height', 'color']);
      const to = [1, height, 1];
      return new Solid(
        { shape: 'tree', at: xz(at, 'tree'), to, width: 1, turn: 0, color, floor: false },
        'tree',
      );
    },
    pole(from: unknown, to: unknown, given?: unknown) {
      const { width = 0.08, color = 'bone' } = options(given, 'pole', ['width', 'color']);
      const ends = { at: xz(from, 'pole'), to: xz(to, 'pole') };
      return new Solid({ shape: 'pole', ...ends, width, turn: 0, color, floor: false }, 'pole');
    },

    // ---- 镜头和按秒的动作 ----

    camera(shot: unknown, given: unknown) {
      const first = { angle: 0, distance: 5, height: 1.4, lens: 35, roll: 0 };
      let state = complete(first, given, 'camera');
      const take = { shot: shot as number, start: state, moves: [], shakes: [] } as {
        shot: number;
        start: unknown;
        moves: unknown[];
        shakes: unknown[];
      };
      read.take(take, `camera(${String(shot)})`);
      if (scene.takes.some((one) => one.shot === shot)) {
        throw new VocabularyError(`camera：第 ${String(shot)} 个镜头写了两次`);
      }
      scene.takes.push(take);
      const chain = {
        to(time: unknown, next: unknown) {
          const { ease = 'smooth', ...changes } = requireOptions(next, 'camera 的 to');
          state = complete(state, changes, 'camera 的 to');
          read.take({ ...take, moves: [{ time, end: state, ease }] }, 'camera 的 to');
          put(take.moves, { time, end: state, ease }, LIMITS.moves, '运镜');
          return chain;
        },
        shake(time: unknown, amount: unknown = 1) {
          read.take({ ...take, shakes: [{ time, amount }] }, 'camera 的 shake');
          put(take.shakes, { time, amount }, LIMITS.moves, '震动');
          return chain;
        },
      };
      return chain;
    },
    beat(time: unknown, text: unknown) {
      put(scene.beats, read.beat({ time, text }, 'beat'), LIMITS.beats, '按秒的动作');
    },
  };
  /** 没有写的和前面一样。 */
  function complete(before: Given, given: unknown, where: string): Given {
    const changes = options(given, where, CAMERA_OPTIONS);
    // 换成绕着拍的，原来固定的地方就不算了。
    const moves = ['angle', 'distance', 'height'].some((name) => name in changes);
    const { at, ...rest } = before;
    const fixed = moves || at === undefined ? {} : { at };
    const next = { ...rest, ...fixed, ...changes };
    if (!('look' in next)) throw new VocabularyError(`${where}：要写 look，看着哪里`);
    const { start } = read.take({ shot: 1, start: next, moves: [], shakes: [] }, where);
    return start;
  }

  const fixed = { ...world, duration, shots: shots.map((one) => ({ ...one })) };
  for (const [name, value] of Object.entries(fixed)) {
    Object.defineProperty(target, name, { value, enumerable: true });
  }
  Math.random = random;
  // 每次执行都要一样，所以不给看现在几点。
  delete target.Date;
  return () => scene;
}
