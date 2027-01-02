import type {
  AspectRatio,
  BlockingFacing,
  BlockingSpot,
  PlateCrop,
  ShotSize,
  StageActor,
  StageCamera,
  StageContent,
  StagePerson,
  StagePose,
  StageShot,
} from '@green-fruit/shared';
import { evaluate } from './evaluate.ts';
import { axesOf } from './filming.ts';
import { add, dot, radians, rotate, scale, subtract, type Vec } from './math.ts';
import { cameraOf } from './render.ts';
import { NUMBERS, type Part, type Track } from './track.ts';
import { type Action, type Joints, readJoints, type Scene } from './vocabulary.ts';

/*
 * 舞台：把一场戏的站位，和一个镜头的机位、姿势，摆成白模里的一帧，和白模用同一套小人和画法。舞台是数据，不是代码，所以
 * 不用解释器，网页上拖一下马上就能画出来。
 */

const ASPECTS: Record<AspectRatio, number> = { '16:9': 1344 / 768, '9:16': 768 / 1344 };
/** 姿势摆好要一会儿，取的是最后一帧。 */
const SPAN = { start: 0, end: 1 } as const;
const BASE: [number, number] = [0, 0.4];
const OWN: [number, number] = [0.45, 0.85];

// ---- 姿势 ----

const NONE: Joints = readJoints({}, '姿势');
const joints = (own: Partial<Joints>): Joints => ({ ...NONE, ...own });
const arm = (raise: number, side: number, bend: number, twist = 0) => ({
  raise,
  side,
  bend,
  twist,
});
const both = (one: ReturnType<typeof arm>) => ({ leftArm: one, rightArm: one });
const body = (lean: number) => ({ lean, side: null, turn: null });
const head = (nod: number) => ({ nod, turn: null, tilt: null });
/** 只摆上身的几种。 */
const UPPER: Partial<Record<StagePose, Joints>> = {
  bow: joints({ body: body(48), head: head(14), ...both(arm(34, 2, 12)) }),
  headDown: joints({ body: body(9), head: head(34) }),
  lookUp: joints({ body: body(-7), head: head(-34) }),
  offer: joints({ body: body(6), ...both(arm(52, -6, 34)) }),
  clasp: joints({ body: body(5), ...both(arm(44, -20, 74, 30)) }),
  armsCrossed: joints({ ...both(arm(30, -14, 96, 62)) }),
  handsOnHips: joints({ ...both(arm(-18, 44, 92, 64)) }),
};

/** 他面前 far 米、高 height 的地方。 */
const ahead = ({ x, z, facing }: Standing, far: number, height: number) => ({
  point: [x + Math.cos(radians(facing)) * far, height, z - Math.sin(radians(facing)) * far] as [
    number,
    number,
    number,
  ],
});
function posed(by: number, actor: StageActor | undefined, at: Standing): Action[] {
  const pose = actor?.pose ?? 'stand';
  const upper = UPPER[pose];
  const act = (own: Pick<Action, 'do' | 'options'>): Action[] => [
    { by, time: BASE, ...own } as Action,
  ];
  const tall = at.height / 1.7;
  const base = upper
    ? act({ do: 'pose', options: { joints: [upper] } })
    : pose === 'point'
      ? act({ do: 'point', options: { to: ahead(at, 5, 1.45 * tall), hand: 'right' } })
      : pose === 'reach'
        ? act({ do: 'reach', options: { to: ahead(at, 2, 1.2 * tall), hands: 2 } })
        : pose === 'guard'
          ? act({ do: 'block', options: { high: false } })
          : pose === 'crouch'
            ? act({ do: 'crouch', options: { depth: 0.85 } })
            : pose === 'kneel' || pose === 'kneelBoth'
              ? act({ do: 'kneel', options: { both: pose === 'kneelBoth' } })
              : pose === 'sit'
                ? act({ do: 'sit', options: { height: 0.45 } })
                : pose === 'lie'
                  ? act({ do: 'fall', options: { to: 'back' } })
                  : [];
  if (!actor?.joints) return base;
  const own = readJoints(actor.joints, 'joints');
  return [...base, { by, time: OWN, do: 'pose', options: { joints: [own] } }];
}

// ---- 摆好一个镜头 ----

/** 一个人在这个镜头里真的站在哪里。 */
export interface Standing {
  characterId: string;
  x: number;
  z: number;
  facing: number;
  height: number;
  color: StagePerson['color'];
}
/** 舞台上的人，这个镜头里挪过、转过的照这个镜头的，不在的去掉。 */
export function standingIn(people: readonly StagePerson[], shot: StageShot): Standing[] {
  return people.flatMap((person) => {
    const actor = shot.actors.find(({ characterId }) => characterId === person.characterId);
    if (actor?.away) return [];
    const { x = person.x, z = person.z, facing = person.facing } = actor ?? {};
    return { ...person, x, z, facing };
  });
}
/** 镜头对着的地方。 */
export function aimOf({ aims, aimHeight }: StageCamera, standing: readonly Standing[]): Vec {
  const own = standing.filter(({ characterId }) => aims.includes(characterId));
  const among = own.length > 0 ? own : standing;
  const middle = (pick: (one: Standing) => number) =>
    among.length === 0 ? 0 : among.reduce((sum, one) => sum + pick(one), 0) / among.length;
  return [middle(({ x }) => x), aimHeight, middle(({ z }) => z)];
}

/**
 * 这个镜头开场的那一帧。里面只有一帧。joints 写错时抛出 VocabularyError。
 *
 * people 永远给全场的人：机位对着的是他们的中间，少给一个，机位就变了。只想画其中几个的写在 shows 里。
 */
export function stageTrack(
  people: readonly StagePerson[],
  shot: StageShot,
  aspectRatio: AspectRatio,
  { shows }: { shows?: readonly string[] | undefined } = {},
): Track {
  const isShown = ({ characterId }: Standing) => !shows || shows.includes(characterId);
  const standing = standingIn(people, shot);
  const actorOf = ({ characterId }: Standing) =>
    shot.actors.find((one) => one.characterId === characterId);
  const { angle, distance, height, lens } = shot.camera;
  const [x, up, z] = aimOf(shot.camera, standing);
  const scene: Scene = {
    people: standing.map((one) => ({
      name: one.characterId,
      color: one.color,
      height: one.height,
      at: [one.x, 0, one.z],
      face: { angle: one.facing },
    })),
    items: standing.flatMap((one, holder) => {
      const kind = isShown(one) && actorOf(one)?.item;
      return kind
        ? [
            {
              kind,
              size: null,
              color: null,
              holder,
              hand: 'right' as const,
              hands: 1 as const,
              at: null,
            },
          ]
        : [];
    }),
    ...{ solids: [], solidMoves: [], beats: [] },
    actions: standing.flatMap((one, by) => posed(by, actorOf(one), one)),
    takes: [
      {
        shot: 1,
        start: { look: { point: [x, up, z] }, angle, distance, height, lens, roll: 0, at: null },
        ...{ moves: [], shakes: [] },
      },
    ],
  };
  const { track } = evaluate(scene, {
    shots: [{ number: 1, ...SPAN }],
    aspect: ASPECTS[aspectRatio],
  });
  const own = track.motion.length / track.frames;
  const isDrawn = ({ person }: Part) => {
    const one = person === undefined ? undefined : standing[person];
    return !one || isShown(one);
  };
  const last = track.motion.slice(-own);
  const moving = track.parts.filter(({ fixed }) => !fixed);
  return {
    ...track,
    frames: 1,
    parts: track.parts.filter(isDrawn),
    motion: Float32Array.from(
      moving.flatMap((part, index) =>
        isDrawn(part) ? [...last.subarray(index * NUMBERS, (index + 1) * NUMBERS)] : [],
      ),
    ),
    camera: track.camera.slice(-NUMBERS),
  };
}

// ---- 画面里有谁 ----

/** 画面里看得到的一个人。 */
export interface SeenPerson {
  characterId: string;
  /** 在画面的哪里，-1 最左，1 最右。站在画面边上的可能超出去一点。 */
  x: number;
  /** 离镜头多远，米。 */
  far: number;
  /** 脸在不在画面里。 */
  hasFace: boolean;
  /** 朝着画面的哪一边。 */
  facing: BlockingFacing;
}

/** 离镜头比这更近的不画，米。和 render.ts 的一样。 */
const NEAR = 0.05;
/** 把画面分成这么多格来量一个人占了多少。 */
const GRID = { across: 32, down: 18 };
/** 占到画面的一百分之一才算看得到。再少的只是一条边。 */
const SHOWN = (GRID.across * GRID.down) / 100;

/** 看过去，碰到的地方有多远。line 往前走 1 米时，far 正好是 1。 */
type Hit = (line: Vec) => number | null;
/**
 * 从 at 往外看，碰不碰得到一个部件。头和身子当成椭圆的，胳膊和腿当成方的，差一点不要紧。整个都在画面外的是 null，不用一格一格去量。
 */
function hitterOf(
  { shape, size: [width, height, depth] }: Part,
  numbers: Float32Array,
  at: Vec,
  isNearFrame: (middle: Vec, radius: number) => boolean,
): Hit | null {
  const [x = 0, y = 0, z = 0, a = 0, b = 0, c = 0, d = 1, long = 1] = numbers;
  const half: Vec = [width / 2, (height * long) / 2, (depth || width) / 2];
  if (!isNearFrame([x, y, z], Math.hypot(...half))) return null;
  const isBox = shape !== 'ball';
  const [across, upward, deep] = ([0, 1, 2] as const).map((axis) =>
    scale(
      rotate([a, b, c, d], [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0]),
      1 / half[axis],
    ),
  ) as [Vec, Vec, Vec];
  const inside = (one: Vec): Vec => [dot(one, across), dot(one, upward), dot(one, deep)];
  const start = inside(subtract(at, [x, y, z]));
  return (line) => {
    const way = inside(line);
    let [enter, leave] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    if (isBox) {
      for (const axis of [0, 1, 2] as const) {
        const by = way[axis] || 1e-9;
        const [one, other] = [(-1 - start[axis]) / by, (1 - start[axis]) / by];
        enter = Math.max(enter, Math.min(one, other));
        leave = Math.min(leave, Math.max(one, other));
      }
      if (enter > leave) return null;
    } else {
      const [p, q] = [dot(way, way), dot(start, way)];
      const rest = q * q - p * (dot(start, start) - 1);
      if (rest < 0) return null;
      enter = (-q - Math.sqrt(rest)) / p;
      leave = (-q + Math.sqrt(rest)) / p;
    }
    return leave < NEAR ? null : Math.max(NEAR, enter);
  };
}

/** 按小人的身体各处看，露出一点就算。从画面左边数起。 */
export function seenIn(
  track: Track,
  people: readonly StagePerson[],
  shot: StageShot,
): SeenPerson[] {
  const camera = cameraOf(track, 0);
  const { right, up, front } = axesOf(camera);
  const half = Math.tan(radians(camera.view) / 2);
  const [wide, tall] =
    track.aspect >= 1 ? [half, half / track.aspect] : [half * track.aspect, half];
  const moving = track.parts.filter(({ fixed }) => !fixed);
  /** 部件外面套一个球，球碰得到画面，或者就在镜头边上。 */
  const isNearFrame = (middle: Vec, radius: number) => {
    const line = subtract(middle, camera.at);
    const far = dot(line, front);
    const isWithin = (value: number, edge: number) =>
      Math.abs(value) - Math.max(0, far) * edge < radius * Math.hypot(1, edge);
    return far > NEAR - radius && isWithin(dot(line, right), wide) && isWithin(dot(line, up), tall);
  };
  /** 一个人占着的那几格的中间在哪里、有多远。占得太少的是 null。 */
  const measure = (person: number) => {
    const own = moving.flatMap((part, index) => {
      if (part.person !== person) return [];
      const numbers = track.motion.subarray(index * NUMBERS, (index + 1) * NUMBERS);
      return hitterOf(part, numbers, camera.at, isNearFrame) ?? [];
    });
    if (own.length === 0) return null;
    const hits: { x: number; far: number }[] = [];
    for (let cell = 0; cell < GRID.across * GRID.down; cell += 1) {
      const x = (((cell % GRID.across) + 0.5) / GRID.across) * 2 - 1;
      const y = ((Math.floor(cell / GRID.across) + 0.5) / GRID.down) * 2 - 1;
      const line = add(front, add(scale(right, x * wide), scale(up, y * tall)));
      const depths = own.flatMap((hit) => hit(line) ?? []);
      if (depths.length > 0) hits.push({ x, far: Math.min(...depths) });
    }
    if (hits.length < SHOWN) return null;
    const middle = (pick: (one: { x: number; far: number }) => number) =>
      hits.reduce((sum, one) => sum + pick(one), 0) / hits.length;
    return { x: middle(({ x }) => x), far: middle(({ far }) => far) };
  };
  return standingIn(people, shot)
    .flatMap((one, person): SeenPerson[] => {
      const places = moving.flatMap((part, index) => {
        if (part.person !== person) return [];
        const [x = 0, y = 0, z = 0] = track.motion.subarray(index * NUMBERS, index * NUMBERS + 3);
        const line = subtract([x, y, z], camera.at);
        const far = dot(line, front);
        return [{ far, x: dot(line, right) / far / wide, y: dot(line, up) / far / tall }];
      });
      const isIn = (at: (typeof places)[number] | undefined) =>
        at !== undefined && at.far > NEAR && Math.abs(at.x) < 1 && Math.abs(at.y) < 1;
      // 头是第一个部件，胸口是第四个，先后见 evaluate.ts。
      const [face, , , body] = places;
      // 离镜头很近的，各处的中间都在画面外，仍然占着一大块，要一格一格地量。
      const isPlain = places.some(isIn) && body !== undefined && body.far > NEAR;
      const chest = isPlain ? body : measure(person);
      if (!chest) return [];
      const way: Vec = [Math.cos(radians(one.facing)), 0, -Math.sin(radians(one.facing))];
      const [across, away] = [dot(way, right), dot(way, front)];
      const facing: BlockingFacing =
        Math.abs(across) >= Math.abs(away) * 0.6
          ? across > 0
            ? '朝右'
            : '朝左'
          : away > 0
            ? '背对镜头'
            : '面向镜头';
      const { characterId } = one;
      return [{ characterId, x: chest.x, far: chest.far, hasFace: isIn(face), facing }];
    })
    .sort((a, b) => a.x - b.x);
}

/** 换成“开场站位”的五处。比最近的人远出这么多的，算靠后。 */
const BACK = 1.3;
export function spotsOf(
  seen: readonly SeenPerson[],
  nameOf: (characterId: string) => string,
): BlockingSpot[] {
  const nearest = Math.min(...seen.map(({ far }) => far));
  return seen.map(({ characterId, x, far, facing }) => ({
    name: nameOf(characterId),
    place: Math.min(4, Math.max(0, Math.round((x + 1) * 2))),
    isBack: far > nearest * BACK,
    facing,
  }));
}

// ---- 背后的空景 ----

/** 空景平常像是站在正面、用这么广的镜头拍的全景。地点的定稿图没有记是怎样拍的，这是估的。 */
const PLATE_LENS = 26;
/** 到了另一头这么多度，就用反方向的空景。 */
const TURNED = 100;
/** 机位多大的角度，转成 -180 到 180。 */
const within = (angle: number) => ((((angle + 180) % 360) + 360) % 360) - 180;

/**
 * 这个镜头的背景是空景里的哪一块。人定过的照人定的，没有定的照机位算：镜头越长，取得越小；从右边拍，背景往左挪；俯拍的，
 * 地平线在画面上面。左右只能估个大概，所以人和 agent 都能改。ratio 是空景的宽和高之比，不知道时当作和画幅一样。
 */
export function framePlate(
  shot: StageShot,
  aspectRatio: AspectRatio,
  ratio = ASPECTS[aspectRatio],
): { side: 'front' | 'back'; crop: PlateCrop } {
  const { angle, lens, distance, height, aimHeight } = shot.camera;
  const turned = within(angle);
  const side = shot.plate?.side ?? (Math.abs(turned) > TURNED ? 'back' : 'front');
  const aspect = ASPECTS[aspectRatio];
  /** 取这么宽时，高占空景的几成。 */
  const tallOf = (width: number) => (width * ratio) / aspect;
  const given = shot.plate?.crop;
  if (given) return { side, crop: fitCrop(given, tallOf) };
  const own = (18 / lens) * Math.min(1, aspect);
  const all = (18 / PLATE_LENS) * Math.min(1, ratio);
  const width = Math.min(1, Math.max(PLATE_MIN, own / all), 1 / tallOf(1));
  const rest = side === 'front' ? turned : within(turned - 180);
  const across = Math.tan(radians(Math.min(80, Math.max(-80, rest))));
  // 往下看多少，地平线就在画面中间的上面多少。
  const rise = (height - aimHeight) / distance / ((own / aspect) * 2);
  const crop = {
    x: 0.5 - across / (all * 2) - width / 2,
    y: 0.5 - (0.5 - rise) * tallOf(width),
    width,
  };
  return { side, crop: fitCrop(crop, tallOf) };
}
/** 和 @green-fruit/shared 的 PLATE_CROP_MIN 差不多，算出来的再小就太糊。 */
const PLATE_MIN = 0.3;
function fitCrop({ x, y, width }: PlateCrop, tallOf: (width: number) => number): PlateCrop {
  const own = Math.min(width, 1 / tallOf(1));
  const inside = (value: number, size: number) => Math.min(1 - size, Math.max(0, value));
  const fine = (value: number) => Math.floor(value * 1000) / 1000;
  return {
    x: fine(inside(x, own)),
    y: fine(inside(y, Math.min(1, tallOf(own)))),
    width: fine(own),
  };
}

/** 看舞台时要写明的。 */
export interface StageNotes {
  /** 每个镜头的站位图上看得到谁：只有写了出场的。按镜头，先后和 shots 一样。 */
  seen: Map<string, SeenPerson[]>;
  /** 机位照得到的全部人，没有写出场的也在里面。站位图不画他们，出开场图时照样画，见 ADR 0034。 */
  inFrame: Map<string, SeenPerson[]>;
  /**
   * 左右反了的：a 平常在 b 的左边（在 shotId 里是这样），在 flipped 里到了右边。byCamera：机位过了轴线；不是的，是人在
   * 那个镜头里换了边，机位没有错。
   */
  flips: { a: string; b: string; shotId: string; flipped: string; byCamera: boolean }[];
  /** 两个人谁在左边，照最早看得清的那个镜头。写在 pairOf 里。 */
  sides: Map<string, { left: string; shotId: string }>;
}
export const pairOf = (one: string, other: string) => [one, other].sort().join(' ');
/** 从 at 看过去，a 是不是在 b 的左边。只看地上的位置。 */
export function isLeftOf(
  a: { x: number; z: number },
  b: { x: number; z: number },
  at: { x: number; z: number },
): boolean {
  return (b.x - a.x) * (at.z - a.z) - (b.z - a.z) * (at.x - a.x) > 0;
}
/** 机位在地上的哪里。 */
export function cameraSpot(
  camera: StageCamera,
  standing: readonly Standing[],
): { x: number; z: number } {
  const [x, , z] = aimOf(camera, standing);
  const angle = radians(camera.angle);
  return { x: x + Math.sin(angle) * camera.distance, z: z + Math.cos(angle) * camera.distance };
}
/** 两个人在画面里离得这么近，分不出谁左谁右。 */
const CLEARLY = 0.12;

/**
 * 全场看一遍：谁在画面里，谁和谁的左右在哪个镜头里反了。先出现的镜头为准。infos 写着每个镜头的出场；左右只比站位图上
 * 看得到的人，不在图上的说他反了，主人看不懂。
 */
export function reviewStage(
  {
    people,
    shots,
    infos,
  }: Pick<StageContent, 'people' | 'shots'> & {
    infos: readonly { shotId: string; cast: readonly string[] }[];
  },
  aspectRatio: AspectRatio,
): StageNotes {
  const inFrame = new Map(
    shots.map((shot) => [shot.shotId, seenIn(stageTrack(people, shot, aspectRatio), people, shot)]),
  );
  const castOf = new Map(infos.map(({ shotId, cast }) => [shotId, cast]));
  const seen = new Map(
    [...inFrame].map(([shotId, own]) => [
      shotId,
      own.filter(({ characterId }) => castOf.get(shotId)?.includes(characterId)),
    ]),
  );
  const sides: StageNotes['sides'] = new Map();
  const flips: StageNotes['flips'] = [];
  for (const [shotId, own] of seen) {
    for (const [index, { characterId: left, x }] of own.entries()) {
      for (const { characterId: right, x: other } of own.slice(index + 1)) {
        if (Math.abs(other - x) < CLEARLY) continue;
        const known = sides.get(pairOf(left, right));
        if (!known) sides.set(pairOf(left, right), { left, shotId });
        else if (known.left !== left) {
          flips.push({
            ...{ a: right, b: left, shotId: known.shotId, flipped: shotId },
            byCamera: isByCamera({ people, shots }, right, left, known.shotId, shotId),
          });
        }
      }
    }
  }
  return { seen, inFrame, flips, sides };
}

/** 人要是还站在原来那个镜头里的地方，从这个机位看左右也是反的，就是机位的事。 */
function isByCamera(
  { people, shots }: Pick<StageContent, 'people' | 'shots'>,
  a: string,
  b: string,
  shotId: string,
  flipped: string,
): boolean {
  const find = (id: string) => shots.find((shot) => shot.shotId === id);
  const [before, now] = [find(shotId), find(flipped)];
  if (!before || !now) return true;
  const standing = standingIn(people, before);
  const [one, other] = [a, b].map((id) => standing.find((own) => own.characterId === id));
  if (!one || !other) return true;
  return !isLeftOf(one, other, cameraSpot(now.camera, standingIn(people, now)));
}

// ---- 程序先排的 ----

/** 要排的一场：每个镜头里有谁。 */
export interface SceneToStage {
  shots: readonly { shotId: string; size: ShotSize | null; cast: readonly string[] }[];
  aspectRatio: AspectRatio;
}
/** 和 @green-fruit/shared 的 STAGE_PEOPLE_MAX 一样。 */
const STAGE_PEOPLE_MAX = 8;
const APART = 1.4;
const HEIGHT = 1.7;
/** 小人的颜色，依次用没有人用的。 */
const COLORS: readonly StagePerson['color'][] = [
  ...(['tan', 'navy', 'orange', 'white', 'green', 'purple', 'red', 'yellow'] as const),
];

/** 站成一排，中间的两个面对面。只有一个人时朝着镜头。 */
function lineUp(characterIds: readonly string[]): StagePerson[] {
  const middle = (characterIds.length - 1) / 2;
  return characterIds.map((characterId, index) => ({
    characterId,
    x: round((index - middle) * APART),
    z: 0,
    facing: characterIds.length === 1 ? 270 : index < middle ? 0 : index > middle ? 180 : 270,
    height: HEIGHT,
    color: COLORS[index % COLORS.length] ?? 'tan',
  }));
}
/** 后来才有的人，站到最右边，朝着大家。 */
function join(people: readonly StagePerson[], characterId: string): StagePerson {
  const last = Math.max(...people.map(({ x }) => x));
  const free = COLORS.find((color) => people.every((one) => one.color !== color));
  return {
    ...{ characterId, x: round(last + APART), z: 0, facing: 180, height: HEIGHT },
    color: free ?? 'tan',
  };
}

const FRAMING: Record<ShotSize, { distance: number; aimHeight: number; lens: number }> = {
  extreme_wide: { distance: 9, aimHeight: 1, lens: 28 },
  wide: { distance: 5.2, aimHeight: 0.95, lens: 35 },
  medium: { distance: 2.8, aimHeight: 1.2, lens: 35 },
  medium_close: { distance: 2.1, aimHeight: 1.35, lens: 40 },
  close: { distance: 1.7, aimHeight: 1.5, lens: 50 },
  extreme_close: { distance: 1.2, aimHeight: 1.55, lens: 60 },
};
/** 照景别放机位：一个人的时候从他脸前面侧一点拍，几个人的时候退到都放得下。 */
function firstCamera(
  { size, cast }: SceneToStage['shots'][number],
  people: readonly StagePerson[],
  aspectRatio: AspectRatio,
): StageCamera {
  const own = people.filter(({ characterId }) => cast.includes(characterId));
  const { distance, aimHeight, lens } = FRAMING[size ?? 'wide'];
  const xs = own.map(({ x }) => x);
  const spread = own.length > 1 ? Math.max(...xs) - Math.min(...xs) + 0.9 : 0;
  // 长边是 36 毫米，竖屏的宽是短边。
  const wide = 36 * Math.min(1, ASPECTS[aspectRatio]);
  const [only] = own;
  const side = only && own.length === 1 ? Math.cos(radians(only.facing)) : 0;
  return {
    aims: own.map(({ characterId }) => characterId),
    aimHeight,
    angle: Math.round(side * 40),
    distance: round(Math.min(FARTHEST, Math.max(distance, (spread * lens) / wide))),
    height: round(Math.min(aimHeight + 0.15, 1.6)),
    // 退到最远还放不下的，换广一点的镜头。
    lens: spread > 0 ? Math.min(lens, Math.floor((FARTHEST * wide) / spread)) : lens,
  };
}
/** 和 STAGE_CAMERA_LIMITS 的 distance 一样。 */
const FARTHEST = 15;
const round = (value: number) => Math.round(value * 100) / 100;

const leave = ({ characterId }: StagePerson): StageActor => ({
  ...{ characterId, pose: 'stand', away: true },
});

/**
 * 补全一场的舞台：存过的照存的，没有的由程序先排。现在已经不出场的人、不在这一场的镜头去掉，所以页面和检查看到的正好
 * 是这一场。
 */
export function completeStage(
  saved: Pick<StageContent, 'people' | 'shots'> | null,
  { shots, aspectRatio }: SceneToStage,
): Pick<StageContent, 'people' | 'shots'> {
  // 再多就认不出谁是谁，先出场的站上去。
  const wanted = [...new Set(shots.flatMap(({ cast }) => cast))].slice(0, STAGE_PEOPLE_MAX);
  const known = (saved?.people ?? []).filter(({ characterId }) => wanted.includes(characterId));
  let people = known.length > 0 ? known : lineUp(wanted);
  for (const characterId of wanted) {
    if (people.some((one) => one.characterId === characterId)) continue;
    people = [...people, join(people, characterId)];
  }
  const isHere = (characterId: string) => people.some((one) => one.characterId === characterId);
  return {
    people,
    shots: shots.map((shot) => {
      const own = saved?.shots.find(({ shotId }) => shotId === shot.shotId);
      if (!own) {
        return {
          shotId: shot.shotId,
          camera: firstCamera(shot, people, aspectRatio),
          // 出场里一个人都没写的是空镜头，别的镜头里的人不站进来。
          actors: shot.cast.length === 0 ? people.map(leave) : [],
        };
      }
      return {
        ...own,
        camera: { ...own.camera, aims: own.camera.aims.filter(isHere) },
        actors: own.actors.filter(({ characterId }) => isHere(characterId)),
      };
    }),
  };
}
