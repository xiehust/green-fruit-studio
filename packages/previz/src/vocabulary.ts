/*
 * 白模的代码能说什么。这一份在两个地方用：隔离的解释器里，agent 一写错就带着行号报出来；外面再把交出来的结果照同样的
 * 规矩读一遍，因为里面的东西 agent 都改得了，不能相信。所以这里不能导入别的文件。
 */

export const FPS = 24;
/** 一份白模里最多多少东西。再多也看不清，还会画很久。 */
export const LIMITS = {
  people: 8,
  items: 20,
  solids: 200,
  actions: 300,
  moves: 200,
  beats: 40,
  beatLength: 200,
  nameLength: 40,
  /** 离中间多远，单位是米。 */
  far: 60,
} as const;

/** 写错了。message 直接给 agent 看。 */
export class VocabularyError extends Error {}
function wrong(where: string, message: string): never {
  throw new VocabularyError(`${where}：${message}`);
}

/** 把一个值读成规矩的样子，读不了就报错。where 是它在哪里，例如“run 的 to”。 */
type Reader<T> = (value: unknown, where: string) => T;
type Shape<Fields> = { [Name in keyof Fields]: Fields[Name] extends Reader<infer T> ? T : never };

const describe = (value: unknown): string =>
  value === undefined ? '没有写' : `现在写的是 ${JSON.stringify(value)?.slice(0, 60)}`;

/** 角色、东西交出来时只留编号。 */
const plain = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && 'ref' in value ? value.ref : value;

const number =
  (min: number, max: number): Reader<number> =>
  (value, where) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      return wrong(where, `要写 ${min} 到 ${max} 的数，${describe(value)}`);
    }
    return value;
  };
const whole =
  (min: number, max: number): Reader<number> =>
  (value, where) =>
    Number.isInteger(value) ? number(min, max)(value, where) : wrong(where, '要写整数');
const flag: Reader<boolean> = (value, where) =>
  typeof value === 'boolean' ? value : wrong(where, `要写 true 或 false，${describe(value)}`);
const oneOf =
  <const T extends readonly (string | number)[]>(...choices: T): Reader<T[number]> =>
  (value, where) =>
    choices.includes(value as T[number])
      ? (value as T[number])
      : wrong(where, `可以写 ${choices.join('、')}，${describe(value)}`);
const text =
  (max: number): Reader<string> =>
  (value, where) => {
    if (typeof value !== 'string' || value.trim() === '') return wrong(where, '要写文字');
    if (value.length > max) return wrong(where, `最多 ${max} 个字`);
    return value.trim();
  };
const optional =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value, where) =>
    value === undefined || value === null ? null : read(value, where);
const withDefault =
  <T>(read: Reader<T>, fallback: T): Reader<T> =>
  (value, where) =>
    value === undefined ? fallback : read(value, where);
const listOf =
  <T>(read: Reader<T>, max: number): Reader<T[]> =>
  (value, where) => {
    if (!Array.isArray(value)) return wrong(where, `要写成一串，${describe(value)}`);
    if (value.length > max) return wrong(where, `最多 ${max} 个`);
    return Array.from(value, (one, index) => read(one, `${where} 的第 ${index + 1} 个`));
  };
function fieldsOf<Fields extends Record<string, Reader<unknown>>>(
  fields: Fields,
): Reader<Shape<Fields>> {
  return (value, where) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return wrong(where, `要写成 { … }，${describe(value)}`);
    }
    for (const name of Object.keys(value)) {
      if (!Object.hasOwn(fields, name)) {
        wrong(where, `没有 ${name} 这一项，可以写 ${Object.keys(fields).join('、')}`);
      }
    }
    const given = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(fields).map(([name, read]) => [
        name,
        read(given[name], `${where} 的 ${name}`),
      ]),
    ) as Shape<Fields>;
  };
}

// ---- 地方、方向、时间 ----

/** 高度是 null 时，就在那里的地面上，包括坡和台阶。 */
export type Place = [x: number, height: number | null, z: number];
const near = number(-LIMITS.far, LIMITS.far);
const place: Reader<Place> = (value, where) => {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) {
    return wrong(where, `要写 [x, z] 或 [x, 高度, z]，${describe(value)}`);
  }
  const [x, second, third] = value;
  return value.length === 2
    ? [near(x, `${where} 的 x`), null, near(second, `${where} 的 z`)]
    : [
        near(x, `${where} 的 x`),
        optional(number(-10, LIMITS.far))(second, `${where} 的高度`),
        near(third, `${where} 的 z`),
      ];
};
const fullPlace: Reader<[number, number, number]> = (value, where) => {
  const [x, height, z] = place(value, where);
  return [x, height ?? 0, z];
};

export const BODY_PARTS = ['chest', 'head', 'hips', 'feet', 'leftHand', 'rightHand'] as const;
export type BodyPart = (typeof BODY_PARTS)[number];
/** 看向、走向、伸向的地方：一个人（的哪里），一件东西，一个点，或者两样的中间。 */
export type Target =
  | { person: number; part: BodyPart }
  | { item: number }
  | { point: Place }
  | { between: [Target, Target] }
  | { at: Target; up: number };
const target: Reader<Target> = (given, where) => {
  const value = plain(given);
  if (Array.isArray(value)) {
    if (typeof value[0] === 'number') return { point: place(value, where) };
    if (value.length === 2) {
      return {
        between: [target(value[0], where), target(value[1], where)],
      };
    }
  }
  if (typeof value === 'object' && value !== null) {
    if ('person' in value) {
      const { person, part } = value as Record<string, unknown>;
      return {
        person: whole(0, LIMITS.people - 1)(person, where),
        part: withDefault(oneOf(...BODY_PARTS), 'chest')(part, where),
      };
    }
    if ('item' in value) return { item: whole(0, LIMITS.items - 1)(value.item, where) };
    if ('point' in value) return { point: place(value.point, where) };
    if ('between' in value) return target(value.between, where);
    if ('at' in value) {
      const { at, up } = value as Record<string, unknown>;
      return { at: target(at, where), up: number(-10, 10)(up ?? 0, `${where} 的 up`) };
    }
  }
  return wrong(where, `要写一个人、一件东西或者 [x, z]，${describe(value)}`);
};

/** 度：0 朝右，90 背对镜头那一边，180 朝左，270 朝着镜头那一边。 */
const SIDES = { right: 0, away: 90, left: 180, camera: 270 } as const;
/** 朝向一个角度，或者一直对着谁。 */
export type Direction = { angle: number } | { toward: Target };
const direction: Reader<Direction> = (value, where) => {
  if (typeof value === 'number') return { angle: number(-720, 720)(value, where) };
  if (typeof value === 'string') {
    const side = oneOf('right', 'away', 'left', 'camera')(value, where);
    return { angle: SIDES[side] };
  }
  const given = value as Record<string, unknown> | null;
  if (typeof given === 'object' && given !== null) {
    if ('angle' in given) return { angle: number(-720, 720)(given.angle, where) };
    if ('toward' in given) return { toward: target(given.toward, where) };
  }
  return { toward: target(value, where) };
};

/** 从第几秒到第几秒。 */
export type Span = [from: number, to: number];
const spanWithin =
  (duration: number): Reader<Span> =>
  (value, where) => {
    if (!Array.isArray(value) || value.length !== 2) {
      return wrong(where, `先写从第几秒到第几秒，例如 [0, 2]，${describe(value)}`);
    }
    const [from, to] = value.map((one) => number(0, 60)(one, `${where} 的时间`)) as Span;
    if (to - from < 0.04) return wrong(where, `[${from}, ${to}] 的结束要比开始晚`);
    if (to > duration + 0.01) {
      return wrong(where, `[${from}, ${to}] 超过了这一段的时长，这一段只有 ${duration} 秒`);
    }
    return [from, Math.min(to, duration)];
  };

// ---- 颜色 ----

/** 名字给 agent 写，label 给主人看，写进提示词的就是名字。 */
export const COLORS = {
  orange: { hex: 0xe08a2c, label: '橙色' },
  white: { hex: 0xf2f3f5, label: '白色' },
  blue: { hex: 0x3f74c9, label: '蓝色' },
  green: { hex: 0x4a9b57, label: '绿色' },
  purple: { hex: 0x8a5bb8, label: '紫色' },
  yellow: { hex: 0xe3c33c, label: '黄色' },
  red: { hex: 0xc8443c, label: '红色' },
  pink: { hex: 0xe08fb0, label: '粉色' },
  brown: { hex: 0x7b5638, label: '棕色' },
  black: { hex: 0x33363b, label: '黑色' },
  tan: { hex: 0xc9a56c, label: '卡其色' },
  navy: { hex: 0x34466f, label: '藏青色' },
  grey: { hex: 0xa2a6ab, label: '灰色' },
  light: { hex: 0xc3c6ca, label: '浅灰' },
  dark: { hex: 0x6c7076, label: '深灰' },
  bone: { hex: 0xe6e1d2, label: '米白' },
} as const;
export type Color = keyof typeof COLORS;
const color = oneOf(...(Object.keys(COLORS) as Color[]));
/** 灰的都留给场景，人用灰的就分不出来。 */
const PERSON_COLORS = [
  'orange',
  'white',
  'blue',
  'green',
  'purple',
  'yellow',
  'red',
  'pink',
  'brown',
  'black',
  'tan',
  'navy',
] as const;

// ---- 人和手里的东西 ----

const personFields = {
  name: text(LIMITS.nameLength),
  color: optional(oneOf(...PERSON_COLORS)),
  height: withDefault(number(0.4, 6), 1.7),
  at: withDefault<Place>(place, [0, null, 0]),
  face: withDefault(direction, { angle: 0 }),
};

export const ITEM_KINDS = ['staff', 'blade', 'stick', 'jar', 'ball', 'box'] as const;
const itemFields = {
  kind: oneOf(...ITEM_KINDS),
  /** 长度，球和罐子是直径。不写就用平常的大小。 */
  size: optional(number(0.03, 6)),
  color: optional(color),
  /** 一开始在谁手里，或者放在哪里。 */
  holder: optional(whole(0, LIMITS.people - 1)),
  hand: withDefault(oneOf('right', 'left'), 'right'),
  hands: withDefault(oneOf(1, 2), 1),
  at: optional(place),
};
export type Item = Shape<typeof itemFields>;

// ---- 场景 ----

const solidFields = {
  shape: oneOf('box', 'slope', 'rock', 'tree', 'pole'),
  at: fullPlace,
  /** 盒子、石头是宽、高、深；坡、杆子是另一头；树只用高。 */
  to: fullPlace,
  width: number(0.01, LIMITS.far * 2),
  turn: number(-720, 720),
  color,
  /** 能不能踩在上面。 */
  floor: flag,
};
export type Solid = Shape<typeof solidFields>;
/** 一件场景在几秒里挪到哪里、转多少，往哪边倒下，或者一根杆子伸到多长（几成）。 */
const solidMoveFields = (duration: number) => ({
  solid: whole(0, LIMITS.solids - 1),
  time: spanWithin(duration),
  to: optional(fullPlace),
  turn: optional(number(-3600, 3600)),
  fall: optional(direction),
  grow: optional(number(0, 5)),
});
export type SolidMove = Shape<ReturnType<typeof solidMoveFields>>;

// ---- 动作 ----

const angle = number(-360, 360);
const jointFields = {
  body: optional(fieldsOf({ lean: optional(angle), side: optional(angle), turn: optional(angle) })),
  hips: optional(
    fieldsOf({
      down: optional(number(-1, 1)),
      forward: optional(number(-1, 1)),
      pitch: optional(angle),
      roll: optional(angle),
      turn: optional(angle),
    }),
  ),
  head: optional(fieldsOf({ nod: optional(angle), turn: optional(angle), tilt: optional(angle) })),
  leftArm: optional(armFields()),
  rightArm: optional(armFields()),
  leftLeg: optional(legFields()),
  rightLeg: optional(legFields()),
  weapon: optional(fieldsOf({ raise: optional(angle), side: optional(angle) })),
};
function armFields() {
  return fieldsOf({
    raise: optional(angle),
    side: optional(angle),
    bend: optional(number(0, 160)),
    twist: optional(angle),
  });
}
function legFields() {
  return fieldsOf({
    raise: optional(angle),
    side: optional(angle),
    bend: optional(number(0, 160)),
  });
}
export type Joints = Shape<typeof jointFields>;
export const readJoints = fieldsOf(jointFields);

/** 每个动作有哪些选项。名字就是写在代码里的。 */
const ACTIONS = {
  walk: moveFields(),
  run: moveFields(),
  sneak: moveFields(),
  /** up：最高处比起点和终点的连线高多少。 */
  jump: {
    to: optional(place),
    up: withDefault(number(0, 20), 0.6),
    flip: optional(oneOf('front', 'back')),
  },
  turn: { to: direction },
  look: { to: optional(target) },
  crouch: { depth: withDefault(number(0.1, 1), 0.6) },
  kneel: { both: withDefault(flag, false) },
  sit: { height: withDefault(number(0, 1.5), 0.45) },
  stand: {},
  fall: { to: withDefault(oneOf('back', 'front'), 'back') },
  fly: { to: place, up: withDefault(number(0, 20), 0.8), spin: withDefault(number(0, 5), 0) },
  hit: { from: withDefault(oneOf('front', 'back'), 'front'), amount: withDefault(number(0, 2), 1) },
  punch: {
    hand: withDefault(oneOf('right', 'left'), 'right'),
    style: withDefault(oneOf('straight', 'hook', 'upper'), 'straight'),
    at: optional(target),
    amount: withDefault(number(0.2, 1.5), 1),
  },
  kick: {
    leg: withDefault(oneOf('right', 'left'), 'right'),
    height: withDefault(number(0.1, 1.8), 1),
    style: withDefault(oneOf('front', 'side'), 'front'),
  },
  swing: {
    style: withDefault(oneOf('overhead', 'left', 'right', 'up', 'thrust', 'spin'), 'overhead'),
    amount: withDefault(number(0.2, 1.5), 1),
    /** 碰到这个人，或者他手里的东西，就停在那里。 */
    against: optional(whole(0, LIMITS.people - 1)),
  },
  block: { high: withDefault(flag, false) },
  point: { to: target, hand: withDefault(oneOf('right', 'left'), 'right') },
  reach: { to: target, hands: withDefault(oneOf(1, 2), 2) },
  give: { to: whole(0, LIMITS.people - 1), item: optional(whole(0, LIMITS.items - 1)) },
  take: { item: whole(0, LIMITS.items - 1) },
  throw: {
    to: target,
    up: withDefault(number(0, 20), 0.6),
    item: optional(whole(0, LIMITS.items - 1)),
  },
  drop: { item: optional(whole(0, LIMITS.items - 1)) },
  /** 自己摆关节。写成一串时，是平均分在这段时间里的几个样子。 */
  pose: { joints: listOf(readJoints, FPS * 31) },
} as const;
function moveFields() {
  return {
    to: target,
    via: withDefault(listOf(place, 20), []),
    /** 不写就朝着走的方向。 */
    face: optional(direction),
    /** 走向一个人时，离他多远停下。 */
    gap: withDefault(number(0, 10), 0.8),
  };
}
export type ActionName = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[];
/** 某个动作的内容。 */
export type ActionOf<Name extends ActionName> = {
  by: number;
  do: Name;
  time: Span;
  options: Shape<(typeof ACTIONS)[Name]>;
};
export type Action = { [Name in ActionName]: ActionOf<Name> }[ActionName];

function readAction(duration: number): Reader<Action> {
  const span = spanWithin(duration);
  const anything: Reader<unknown> = (value) => value;
  return (value, where) => {
    const given = fieldsOf({
      by: whole(0, LIMITS.people - 1),
      do: oneOf(...ACTION_NAMES),
      time: anything,
      options: anything,
    })(value, where);
    const { by, do: name } = given;
    const time = span(given.time, name);
    return { by, do: name, time, options: fieldsOf(ACTIONS[name])(given.options, name) } as Action;
  };
}

// ---- 镜头 ----

const cameraFields = {
  /** 画面正中看着哪里。 */
  look: target,
  /** 从哪一边拍，度：0 是正面，往右绕是正的，90 在右边，180 在背后。 */
  angle: number(-3600, 3600),
  distance: number(0.2, LIMITS.far),
  /** 镜头离地面多高，不是离看着的地方。 */
  height: number(-5, LIMITS.far),
  /** 焦距，和全画幅相机一样：24 很宽，35 平常，85 是特写。 */
  lens: number(10, 200),
  /** 往一边歪多少度。 */
  roll: number(-180, 180),
  /** 写了就固定放在这里，angle、distance 和 height 都不看。 */
  at: optional(fullPlace),
};
export type CameraState = Shape<typeof cameraFields>;
export const CAMERA_OPTIONS = Object.keys(cameraFields);
const takeFields = (duration: number) => ({
  /** 第几个镜头，从 1 开始数。 */
  shot: whole(1, 60),
  start: fieldsOf(cameraFields),
  moves: listOf(
    fieldsOf({
      time: spanWithin(duration),
      end: fieldsOf(cameraFields),
      ease: withDefault(oneOf('smooth', 'linear'), 'smooth'),
    }),
    LIMITS.moves,
  ),
  shakes: listOf(fieldsOf({ time: spanWithin(duration), amount: number(0, 3) }), LIMITS.moves),
});
export type Take = Shape<ReturnType<typeof takeFields>>;

const beatFields = (duration: number) => ({
  time: spanWithin(duration),
  text: text(LIMITS.beatLength),
});
/** 这几秒发生什么。 */
export type Beat = Shape<ReturnType<typeof beatFields>>;

// ---- 整份 ----

export interface Person extends Omit<Shape<typeof personFields>, 'color'> {
  color: Color;
}
export interface Scene {
  people: Person[];
  items: Item[];
  solids: Solid[];
  solidMoves: SolidMove[];
  actions: Action[];
  takes: Take[];
  beats: Beat[];
}

/** 一段里的一个镜头，从第几秒到第几秒。 */
export interface ShotSpan {
  number: number;
  start: number;
  end: number;
}

/** 一样一样地读。解释器里每写一句就读一句，外面最后把整份再读一遍。 */
export function readersFor(duration: number) {
  return {
    person: ((value, where) => {
      const { color: own, ...person } = fieldsOf(personFields)(value, where);
      if (own === null) return wrong(where, '没有颜色');
      return { ...person, color: own };
    }) as Reader<Person>,
    item: fieldsOf(itemFields),
    solid: fieldsOf(solidFields),
    solidMove: fieldsOf(solidMoveFields(duration)),
    action: readAction(duration),
    take: fieldsOf(takeFields(duration)),
    beat: fieldsOf(beatFields(duration)),
  };
}
/** 没有写颜色的，按先后各用一种。 */
export const colorFor = (index: number): Color =>
  PERSON_COLORS[index % PERSON_COLORS.length] ?? 'orange';

/** 解释器交出来的，一样都不相信，从头读一遍。编号指的东西也都要在。 */
export function readScene(value: unknown, duration: number): Scene {
  const read = readersFor(duration);
  const scene = fieldsOf({
    people: listOf(read.person, LIMITS.people),
    items: listOf(read.item, LIMITS.items),
    solids: listOf(read.solid, LIMITS.solids),
    solidMoves: listOf(read.solidMove, LIMITS.moves),
    actions: listOf(read.action, LIMITS.actions),
    takes: listOf(read.take, 60),
    beats: listOf(read.beat, LIMITS.beats),
  })(value, '白模');
  const { people, items, solids } = scene;
  const mustBe = (index: number | null, list: readonly unknown[], what: string) => {
    if (index !== null && index >= list.length) wrong('白模', `没有第 ${index + 1} ${what}`);
  };
  const checkTarget = (one: Target | null): void => {
    if (one === null) return;
    if ('person' in one) mustBe(one.person, people, '个人');
    else if ('item' in one) mustBe(one.item, items, '件东西');
    else if ('between' in one) one.between.forEach(checkTarget);
    else if ('at' in one) checkTarget(one.at);
  };
  const checkDirection = (one: Direction | null) => {
    if (one && 'toward' in one) checkTarget(one.toward);
  };
  for (const { face } of people) checkDirection(face);
  for (const { holder } of items) mustBe(holder, people, '个人');
  for (const { solid, fall } of scene.solidMoves) {
    mustBe(solid, solids, '件场景');
    checkDirection(fall);
  }
  for (const { start, moves } of scene.takes) {
    for (const { look } of [start, ...moves.map(({ end }) => end)]) checkTarget(look);
  }
  for (const action of scene.actions) {
    mustBe(action.by, people, '个人');
    const { do: name, options } = action;
    if (name === 'walk' || name === 'run' || name === 'sneak') {
      checkTarget(options.to);
      checkDirection(options.face);
    } else if (name === 'turn') checkDirection(options.to);
    else if (name === 'look' || name === 'point' || name === 'reach') checkTarget(options.to);
    else if (name === 'punch') checkTarget(options.at);
    else if (name === 'swing') mustBe(options.against, people, '个人');
    else if (name === 'throw') {
      checkTarget(options.to);
      mustBe(options.item, items, '件东西');
    } else if (name === 'give') {
      mustBe(options.to, people, '个人');
      mustBe(options.item, items, '件东西');
    } else if (name === 'take' || name === 'drop') mustBe(options.item, items, '件东西');
  }
  return scene;
}
