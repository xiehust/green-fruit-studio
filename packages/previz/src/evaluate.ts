import { createClashes } from './clashes.ts';
import { type Camera, filmAt } from './filming.ts';
import { groundAt } from './ground.ts';
import { createItems, sizeOf } from './items.ts';
import {
  add,
  combine,
  dot,
  type Frame,
  mix,
  mixVec,
  NO_TURN,
  normalize,
  pointUpTo,
  progress,
  type Quat,
  rotate,
  scale,
  smooth,
  subtract,
  turnAbout,
  type Vec,
} from './math.ts';
import { createPerson, type Figure, partOf } from './people.ts';
import { BODY } from './pose.ts';
import { angleOf, createRoutes } from './routes.ts';
import { NUMBERS, type Part, type Track } from './track.ts';
import {
  COLORS,
  FPS,
  type Item,
  type Scene,
  type ShotSpan,
  type Solid,
  type Target,
  VocabularyError,
} from './vocabulary.ts';

/** 地面多大。 */
const GROUND = 160;

/** 按写的算出每一帧。写得前后对不上的，抛出 VocabularyError。notes 是兵器该碰到的没有碰到之类，只是提醒。 */
export function evaluate(
  scene: Scene,
  { shots, aspect }: { shots: readonly ShotSpan[]; aspect: number },
): { track: Track; notes: string[] } {
  checkTakes(scene, shots);
  const duration = shots.at(-1)?.end ?? 0;
  const frames = Math.max(1, Math.round(duration * FPS));
  const items = createItems(scene);
  const acted = { ...scene, actions: [...scene.actions, ...items.receiving] };
  const routes = createRoutes(scene);
  const people = scene.people.map((_, index) =>
    createPerson(index, acted, routes, items.holdingAt),
  );
  const solids = scene.solids.map((solid, index) => {
    const moves = scene.solidMoves
      .filter((move) => move.solid === index)
      .toSorted((a, b) => a.time[0] - b.time[0]);
    return { solid, moves, parts: partsOfSolid(solid) };
  });

  const parts: Part[] = [
    {
      shape: 'box',
      size: [GROUND, 0.2, GROUND],
      color: 0xb9bcc0,
      fixed: [0, -0.1, 0, ...NO_TURN, 1],
    },
  ];
  const isFixed = (one: (typeof solids)[number]) => one.moves.length === 0;
  for (const one of solids) {
    if (!isFixed(one)) continue;
    for (const { part, place } of one.parts)
      parts.push({ ...part, fixed: place(standing(one.solid)) });
  }
  // 从这里开始都会动，先后和下面每一帧写的一样。
  for (const [index, person] of scene.people.entries()) parts.push(...bodyParts(person, index));
  for (const item of scene.items) parts.push(...partsOfItem(item).map(({ part }) => part));
  for (const one of solids) if (!isFixed(one)) parts.push(...one.parts.map(({ part }) => part));

  const moving = parts.filter(({ fixed }) => !fixed).length;
  const motion = new Float32Array(frames * moving * NUMBERS);
  const camera = new Float32Array(frames * NUMBERS);
  let at = 0;
  const write = (numbers: readonly number[]) => {
    motion.set(numbers, at);
    at += NUMBERS;
  };
  const clashes = createClashes(scene, items.weaponOf);
  let itemFrames: Frame[] = scene.items.map(({ at: place }) => ({
    at: place ? [place[0], place[1] ?? 0, place[2]] : [0, 1, 0],
    turn: NO_TURN,
  }));
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame / FPS;
    const started = people.map((person) => person.start(t));
    /** 胳膊和头还没有算的时候，用站的地方和胸口。 */
    const roughly = (target: Target): Vec =>
      locate(target, (index, part) => {
        const { root, chest, hips } = started[index] ?? {};
        if (!root || !chest || !hips) return [0, 1, 0];
        const size = (scene.people[index]?.height ?? BODY.height) / BODY.height;
        if (part === 'feet') return root.at;
        if (part === 'hips') return hips.at;
        const up = part === 'head' ? BODY.neck + BODY.head : BODY.shoulders * 0.7;
        return add(chest.at, rotate(chest.turn, [0, up * size, 0]));
      });
    const figures = people.map((person, index) => {
      const own = started[index];
      if (!own) throw new Error('少了一个人');
      return person.finish(t, own, roughly);
    });
    clashes.stopAt(t, figures, (index, swing, at) => {
      const [person, own] = [people[index], started[index]];
      if (!person || !own) throw new Error('少了一个人');
      return person.stopped(t, own, swing, at, roughly);
    });
    const exactly = (target: Target): Vec =>
      locate(target, (index, part) => {
        const figure = figures[index];
        return figure ? partOf(figure, part) : [0, 1, 0];
      });
    itemFrames = items.framesAt(t, figures, exactly);
    for (const figure of figures) for (const numbers of placeBody(figure)) write(numbers);
    for (const [index, item] of scene.items.entries()) {
      const place = itemFrames[index] ?? { at: [0, 0, 0], turn: NO_TURN };
      for (const one of partsOfItem(item)) write(one.place(place));
    }
    for (const one of solids) {
      if (isFixed(one)) continue;
      const state = moved(one, t, exactly);
      for (const { place } of one.parts) write(tipped(place(state), state));
    }
    camera.set(
      cameraNumbers(filmAt(scene.takes, shots, t, steady(exactly, figures))),
      frame * NUMBERS,
    );
  }

  function locate(
    target: Target,
    person: (index: number, part: Parameters<typeof partOf>[1]) => Vec,
  ): Vec {
    if ('person' in target) return person(target.person, target.part);
    if ('item' in target) return itemFrames[target.item]?.at ?? [0, 1, 0];
    if ('at' in target) return add(locate(target.at, person), [0, target.up, 0]);
    if ('between' in target) {
      const [a, b] = target.between;
      return mixVec(locate(a, person), locate(b, person), 0.5);
    }
    const [x, height, z] = target.point;
    return [x, height ?? groundAt(scene.solids, x, z, 100), z];
  }
  const track = {
    aspect,
    frames,
    parts,
    people: scene.people.map(({ name, color, height }) => ({ name, color, height })),
    cuts: shots.slice(1).map(({ start }) => Math.round(start * FPS)),
    beats: scene.beats,
    motion,
    camera,
  };
  return { track, notes: clashes.notes() };
}

/** 镜头跟着一个人时，不跟着他走路的一颠一颠晃，所以看的是站着时胸口的高度。 */
function steady(whereIs: (target: Target) => Vec, figures: readonly Figure[]) {
  const find = (target: Target): Vec => {
    if ('at' in target) return add(find(target.at), [0, target.up, 0]);
    if ('between' in target) {
      return mixVec(find(target.between[0]), find(target.between[1]), 0.5);
    }
    const figure = 'person' in target && target.part === 'chest' && figures[target.person];
    if (!figure) return whereIs(target);
    const low = clampedDrop(figure);
    return add(figure.root.at, [0, 1.12 * figure.size - low, 0]);
  };
  return find;
}
/** 蹲下、倒下时跟着低下来，小的起伏不管。 */
function clampedDrop({ hips, root, size }: Figure): number {
  const drop = BODY.standing * size - (hips.at[1] - root.at[1]);
  return Math.max(0, drop - 0.12 * size);
}

const cameraNumbers = ({ at, look, roll, view }: Camera) => [...at, ...look, roll, view];

function checkTakes({ takes }: Scene, shots: readonly ShotSpan[]) {
  for (const [index, { start, end }] of shots.entries()) {
    const take = takes.find(({ shot }) => shot === index + 1);
    const which = `第 ${index + 1} 个镜头（${start}～${end} 秒）`;
    if (!take) {
      throw new VocabularyError(
        `${which}没有写怎么拍，要有一句 camera(${index + 1}, { look: …, … })`,
      );
    }
    for (const { time } of [...take.moves, ...take.shakes]) {
      if (time[0] < start - 0.01 || time[1] > end + 0.01) {
        throw new VocabularyError(`camera(${index + 1}) 里的 [${time}] 不在${which}里面`);
      }
    }
  }
  const extra = takes.find(({ shot }) => shot > shots.length);
  if (extra) {
    throw new VocabularyError(`这一段只有 ${shots.length} 个镜头，不能写 camera(${extra.shot}, …)`);
  }
}

// ---- 人的各个部件 ----

const darker = (color: number, by: number) => {
  const channel = (shift: number) => Math.round(((color >> shift) & 255) * by) << shift;
  return channel(16) | channel(8) | channel(0);
};
/** 先后和 placeBody 一样。 */
function bodyParts({ color, height }: Scene['people'][number], person: number): Part[] {
  const size = height / BODY.height;
  const own = COLORS[color].hex;
  const limb = (thick: number, long: number): Part => ({
    shape: 'capsule',
    size: [thick * size, long * size, 0],
    color: own,
    person,
  });
  const ball = (x: number, y: number, z: number, tone = 1): Part => ({
    shape: 'ball',
    size: [x * size, y * size, z * size],
    color: darker(own, tone),
    person,
  });
  return [
    ball(0.225, 0.26, 0.2),
    // 鼻子和脚尖深一点，看得出朝着哪边。
    {
      shape: 'cone',
      size: [0.07 * size, 0.1 * size, 0],
      color: darker(own, 0.6),
      person,
    },
    limb(0.1, 0.18),
    ball(0.25, 0.42, 0.42),
    ball(0.2, 0.28, 0.27),
    ball(0.21, 0.22, 0.31),
    ...['left', 'right'].flatMap(() => [
      limb(0.165, BODY.thigh),
      limb(0.125, BODY.shin),
      { ...limb(0.09, 0.17), color: darker(own, 0.7) },
      limb(0.105, BODY.upperArm),
      limb(0.085, BODY.forearm),
      ball(0.1, 0.1, 0.1),
    ]),
  ];
}
function placeBody(figure: Figure): number[][] {
  const { head, chest, hips, legs, arms, size } = figure;
  const inside = (frame: Frame, v: Vec, turn: Quat = NO_TURN): number[] => [
    ...add(frame.at, rotate(frame.turn, scale(v, size))),
    ...combine(frame.turn, turn),
    1,
  ];
  const limb = (from: Vec, to: Vec): number[] => [
    ...mixVec(from, to, 0.5),
    ...pointUpTo(normalize(subtract(to, from))),
    1,
  ];
  const nose = turnAbout([0, 0, 1], -90);
  return [
    inside(head, [0, 0, 0]),
    inside(head, [0.13, -0.01, 0], nose),
    inside(chest, [0, BODY.neck + 0.02, 0]),
    inside(chest, [0, 0.27, 0]),
    inside(chest, [0, 0.06, 0]),
    inside(hips, [0, 0.01, 0]),
    ...(['left', 'right'] as const).flatMap((side) => {
      const leg = legs[`${side}Leg`];
      const arm = arms[`${side}Arm`];
      return [
        limb(leg.hip, leg.knee),
        limb(leg.knee, leg.ankle),
        limb(add(leg.ankle, [0, -0.025 * size, 0]), add(leg.toe, [0, -0.025 * size, 0])),
        limb(arm.shoulder, arm.elbow),
        limb(arm.elbow, arm.hand),
        [...arm.hand, ...chest.turn, 1],
      ];
    }),
  ];
}

// ---- 手里的东西和场景 ----

interface Placed<State> {
  part: Part;
  place(state: State): number[];
}
const ITEM_COLORS: Record<Item['kind'], number> = {
  staff: 0x35373b,
  blade: 0x35373b,
  stick: 0x35373b,
  jar: 0x7b5638,
  ball: 0xc8443c,
  box: 0x7b5638,
};
function partsOfItem(item: Item): Placed<Frame>[] {
  const size = sizeOf(item);
  const color = item.color ? COLORS[item.color].hex : ITEM_COLORS[item.kind];
  const one = (part: Omit<Part, 'color'>, at: Vec = [0, 0, 0]): Placed<Frame> => ({
    part: { ...part, color },
    place: (frame) => [...add(frame.at, rotate(frame.turn, at)), ...frame.turn, 1],
  });
  switch (item.kind) {
    case 'staff':
    case 'stick':
      return [one({ shape: 'cylinder', size: [0.055, size, 0] })];
    case 'blade':
      return [
        one({ shape: 'box', size: [0.075, size * 0.8, 0.02] }, [0, size * 0.1, 0]),
        one({ shape: 'box', size: [0.17, 0.03, 0.05] }, [0, -size * 0.3, 0]),
        one({ shape: 'cylinder', size: [0.036, size * 0.22, 0] }, [0, -size * 0.4, 0]),
      ];
    case 'jar':
      return [
        one({ shape: 'ball', size: [size, size * 0.95, size] }),
        one({ shape: 'cylinder', size: [size * 0.5, size * 0.3, 0] }, [0, size * 0.5, 0]),
      ];
    case 'ball':
      return [one({ shape: 'ball', size: [size, size, size] })];
    case 'box':
      return [one({ shape: 'box', size: [size, size, size] })];
  }
}

/** 一件场景现在放在哪里、转了多少、伸了几成，往哪边倒了多少度。 */
interface Standing {
  at: Vec;
  turn: number;
  grow: number;
  /** 绕着哪里转、怎样转。没有倒的为 null。 */
  tip: { pivot: Vec; turn: Quat } | null;
}
const standing = ({ at, turn }: Solid): Standing => ({ at, turn, grow: 1, tip: null });
/** 写了伸长的，一开始还没有伸出来。第一次就写 0 的是缩回去，一开始是整根。 */
function grownAtFirst(moves: Scene['solidMoves']): number {
  const grows = moves.filter(({ grow }) => grow !== null);
  const [first] = grows;
  if (!first) return 1;
  const isHidden = first.time[0] < 0.05 && grows.length > 1;
  return first.grow === 0 && !isHidden ? 1 : 0;
}
function moved(
  { solid, moves }: { solid: Solid; moves: Scene['solidMoves'] },
  t: number,
  whereIs: (target: Target) => Vec,
): Standing {
  let state = { ...standing(solid), grow: grownAtFirst(moves) };
  let falling: { way: number; part: number } | null = null;
  for (const { time, to, turn, grow, fall } of moves) {
    const now = progress(t, ...time);
    const u = smooth(now);
    state = {
      at: to ? mixVec(state.at, to, u) : state.at,
      turn: turn === null ? state.turn : mix(state.turn, turn, u),
      grow: grow === null ? state.grow : mix(state.grow, grow, u),
      tip: null,
    };
    if (fall && now > 0) {
      const goal = 'angle' in fall ? null : subtract(whereIs(fall.toward), state.at);
      const way = 'angle' in fall ? fall.angle : angleOf(goal?.[0] ?? 0, goal?.[2] ?? 0);
      // 越倒越快。
      falling = { way, part: now ** 2.2 };
    }
  }
  return falling ? { ...state, tip: fallen(solid, state, falling) } : state;
}
/** 往一边倒：绕着那一边贴地的地方转，所以不会陷到地里去。 */
function fallen(
  { shape, at, to }: Solid,
  state: Standing,
  { way, part }: { way: number; part: number },
): Standing['tip'] {
  const toward = rotate(turnAbout([0, 1, 0], way), [1, 0, 0]);
  const apart = (Math.PI * (way - state.turn)) / 180;
  const half =
    shape === 'box' || shape === 'rock'
      ? (Math.abs(Math.cos(apart)) * to[0] + Math.abs(Math.sin(apart)) * to[2]) / 2
      : shape === 'tree'
        ? to[1] * 0.035
        : 0;
  // 杆子本来就斜着的，倒到平着就停。树有树冠撑着，倒不平。
  const line = rotate(turnAbout([0, 1, 0], state.turn), subtract(to, at));
  const lean = shape === 'pole' ? (Math.atan2(dot(line, toward), line[1]) * 180) / Math.PI : 0;
  const most = shape === 'tree' ? 76 : 90 - lean;
  return {
    pivot: add(state.at, scale(toward, half)),
    turn: turnAbout([toward[2], 0, -toward[0]], most * part),
  };
}
function tipped(numbers: number[], { tip }: Standing): number[] {
  if (!tip) return numbers;
  const [x = 0, y = 0, z = 0, a = 0, b = 0, c = 0, d = 1, grow = 1] = numbers;
  return [
    ...add(tip.pivot, rotate(tip.turn, subtract([x, y, z], tip.pivot))),
    ...combine(tip.turn, [a, b, c, d]),
    grow,
  ];
}

function partsOfSolid(solid: Solid): Placed<Standing>[] {
  const { shape, to, at, width } = solid;
  const color = COLORS[solid.color].hex;
  const upright = (part: Omit<Part, 'color'>, middle: number, tone = 1): Placed<Standing> => ({
    part: { ...part, color: darker(color, tone) },
    place: (state) => [
      ...add(state.at, [0, middle * state.grow, 0]),
      ...turnAbout([0, 1, 0], state.turn),
      state.grow,
    ],
  });
  switch (shape) {
    case 'box':
      return [upright({ shape: 'box', size: to }, to[1] / 2)];
    case 'rock':
      return [upright({ shape: 'rock', size: to }, to[1] * 0.42)];
    case 'tree': {
      const height = to[1];
      return [
        upright({ shape: 'cylinder', size: [height * 0.07, height * 0.5, 0] }, height * 0.25, 0.8),
        upright(
          { shape: 'rock', size: [height * 0.55, height * 0.6, height * 0.55] },
          height * 0.68,
        ),
      ];
    }
    case 'pole': {
      const line = subtract(to, at);
      const far = Math.hypot(...line);
      const way = normalize(line);
      return [
        {
          part: { shape: 'cylinder', size: [width, Math.max(0.01, far), 0], color },
          // 从起点那一头伸出来。
          place: (state) => [
            ...add(state.at, scale(way, (far * state.grow) / 2)),
            ...combine(turnAbout([0, 1, 0], state.turn), pointUpTo(way)),
            state.grow,
          ],
        },
      ];
    }
    case 'slope': {
      const flat: Vec = [to[0] - at[0], 0, to[2] - at[2]];
      const run = Math.hypot(...flat);
      const [low, high] = [Math.min(at[1], to[1]), Math.max(at[1], to[1])];
      // 坡是一块三角，低的一头在自己的 -x 那边。
      const rising = to[1] >= at[1] ? flat : scale(flat, -1);
      const forward = normalize(rising, [1, 0, 0]);
      const angle = (Math.atan2(-forward[2], forward[0]) * 180) / Math.PI;
      const middle: Vec = [(to[0] - at[0]) / 2, (high + low) / 2 - at[1], (to[2] - at[2]) / 2];
      return [
        {
          part: { shape: 'wedge', size: [run, Math.max(0.01, high - low), width], color },
          place: (state) => [
            ...add(state.at, middle),
            ...turnAbout([0, 1, 0], angle + state.turn),
            1,
          ],
        },
      ];
    }
  }
}
