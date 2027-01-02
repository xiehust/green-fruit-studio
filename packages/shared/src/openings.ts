import { z } from 'zod';
import {
  ACTIVE_STATUSES,
  ACTIVITY_LABELS,
  activityOf,
  type Budget,
  fingerprintSchema,
  isIdle,
  type Job,
} from './jobs.ts';
import type { ShotSize } from './shots.ts';
import type { PlateCrop, StagePose } from './stage.ts';
import { textSchema } from './text.ts';
import type { AspectRatio } from './works.ts';

/*
 * 空景和开场图，见 ADR 0034。空景是一场戏里没有人的背景；开场图是一个镜头的第一帧：舞台上的小人贴在空景上，再由图片
 * 模型换成定稿的人。
 */

/** 空景有两面：从正面拍的背景，和正反打时另一头的背景。 */
export const PLATE_SIDES = ['front', 'back'] as const;
export type PlateSide = (typeof PLATE_SIDES)[number];
export const PLATE_SIDE_LABELS: Record<PlateSide, string> = { front: '正面', back: '反方向' };

/** 这两种图都是任务表里的图片任务，不属于造型和地点，所以和 ImageTarget 分开。 */
export const PICTURE_TARGETS = ['plate', 'opening'] as const;
export type PictureTarget = (typeof PICTURE_TARGETS)[number];
export const PICTURE_TARGET_LABELS: Record<PictureTarget, string> = {
  plate: '空景',
  opening: '开场图',
};

/**
 * 一张空景。view 是从里面取哪个方向，现在的空景就是一张平的图，总是 null；以后一张空景可以是一张全景，再写明取景的方向，
 * 所以用到空景的地方都要带着它。
 */
export interface Plate {
  mediaId: string;
  view: null;
}

/** 出开场图时，这个镜头是什么样。以后变了哪样，靠它说得出来。 */
export interface OpeningSnapshot {
  aspectRatio: AspectRatio;
  camera: {
    /** 机位和对着的地方，都是舞台上的位置。 */
    at: [number, number, number];
    aim: [number, number, number];
    lens: number;
  };
  /** 画面里看得到的人，从左到右。不在画面里的怎样动都不算变。 */
  people: OpeningPerson[];
  plate: Plate & { side: PlateSide; crop: PlateCrop };
}
export interface OpeningPerson {
  characterId: string;
  name: string;
  x: number;
  z: number;
  facing: number;
  height: number;
  pose: StagePose;
  joints?: Record<string, Record<string, number>>;
  item?: string;
  lookId: string;
  /** 哪一版定稿。 */
  approvedId: string;
}

/** 存进数据库再读出来，字段的先后会变，所以不能直接比 JSON。 */
export const toStable = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) =>
    one !== null && typeof one === 'object' && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  );
const same = (a: unknown, b: unknown) => toStable(a) === toStable(b);
/** 出图之后变了什么，给人看的。没有变就是空的。now 为 null 是现在已经摆不出来，例如空景没有了。 */
export function compareOpenings(old: OpeningSnapshot, now: OpeningSnapshot | null): string[] {
  if (!now) return ['现在缺空景或者定稿'];
  const find = ({ people }: OpeningSnapshot, id: string) =>
    people.find(({ characterId }) => characterId === id);
  const added = now.people.filter(({ characterId }) => !find(old, characterId));
  const gone = old.people.filter(({ characterId }) => !find(now, characterId));
  const list = (people: readonly OpeningPerson[]) => people.map(({ name }) => name).join('、');
  const isMoved = !same(old.camera, now.camera);
  return [
    ...(added.length > 0 ? [`画面里多了${list(added)}`] : []),
    ...(gone.length > 0 ? [`画面里没有${list(gone)}了`] : []),
    ...now.people.flatMap((person) => {
      const before = find(old, person.characterId);
      if (!before) return [];
      const { x, z, facing, height, pose, joints, item, lookId, approvedId, name } = person;
      return [
        ...(same([x, z, facing, height], [before.x, before.z, before.facing, before.height])
          ? []
          : [`${name}的站位改过`]),
        ...(same([pose, joints, item], [before.pose, before.joints, before.item])
          ? []
          : [`${name}的姿势改过`]),
        ...(lookId !== before.lookId
          ? [`${name}换了造型`]
          : approvedId !== before.approvedId
            ? [`${name}重新定稿过`]
            : []),
      ];
    }),
    ...(isMoved ? ['机位改过'] : []),
    ...(old.plate.mediaId !== now.plate.mediaId
      ? ['空景换过']
      : // 取景框没有自己定的，跟着机位走，不说两遍。
        !isMoved && !same(old.plate.crop, now.plate.crop)
        ? ['取景框改过']
        : []),
  ];
}

// ---- 从选好的开场图开始拍，见 ADR 0035 ----

/** 选好开场图的镜头怎么拍。withPlate 为 null 是照景别自动。 */
const openingUse = { fromOpening: z.boolean(), withPlate: z.boolean().nullable() };
export const openingUseSchema = z.strictObject({
  ...openingUse,
  replaces: z.strictObject(openingUse),
});
export type OpeningUse = z.input<typeof openingUseSchema>['replaces'];

/** 中景和更远的带着空景，地方更稳。近的不带：带了镜头会自己往后拉，回到空景的样子，人还会不见。 */
const WITH_PLATE: readonly ShotSize[] = ['extreme_wide', 'wide', 'medium'];
/** 没有写景别的看机位：画面的短边拍得到这么多米，就算中景。 */
const MEDIUM_METERS = 1.3;
export function bringsPlate(size: ShotSize | null, { camera }: Pick<OpeningSnapshot, 'camera'>) {
  if (size) return WITH_PLATE.includes(size);
  const far = Math.hypot(...camera.at.map((value, axis) => value - (camera.aim[axis] ?? 0)));
  return (far * 20.25) / camera.lens >= MEDIUM_METERS;
}

/** 这一段会从哪张开场图开始拍。没有镜头选过开场图的，没有这一份。 */
export interface OpeningPreview {
  sceneId: string;
  shotId: string;
  jobId: string;
  /** 舞台上的编号，第几张。 */
  number: number;
  mediaId: string;
  /** 图里一共几个人，比舞台上多的时候才有。 */
  peopleCount?: number;
  use: OpeningUse;
  /** 这一次真的从它开始。 */
  isUsed: boolean;
  /** 本来会从它开始，这一次写明了不用。 */
  isSkipped?: true;
  /** 想从它开始，却不能的原因。主人自己选了老办法的为空。 */
  why: string;
  /** isOwn：是这一场自己的空景，不是地点的定稿图。 */
  plate: { mediaId: string; isSent: boolean; isOwn: boolean };
  /** 选了之后变了什么，见 compareOpenings。没有用它的不看。 */
  changes: string[];
}

export const PICTURES_AT_ONCE_MAX = 4;
export const PICTURE_NOTE_MAX_LENGTH = 500;
export const PICTURE_PEOPLE_MAX = 20;
/** 写的人数为什么不行，没有问题为空。figures 是舞台上这个镜头里看得到几个人。 */
export const peopleCountProblem = (
  peopleCount: number | null,
  { figures, note }: { figures: number; note: string },
): string => {
  if (peopleCount === null || peopleCount === figures) return '';
  if (peopleCount < figures) {
    return `舞台上这个镜头里就有 ${figures} 个人，不能写 ${peopleCount} 个。不要画的，在舞台上把他设成不在这个镜头里`;
  }
  return note.trim() === ''
    ? `比舞台上多 ${peopleCount - figures} 个人，请在“另外要说的”里写明是谁、站在哪里`
    : '';
};
/** 一次给几个镜头出。 */
export const OPENINGS_AT_ONCE_MAX = 40;
const pictureItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('plate'),
    side: z.enum(PLATE_SIDES),
    fingerprint: fingerprintSchema,
  }),
  z.strictObject({
    kind: z.literal('opening'),
    shotId: z.uuid(),
    fingerprint: fingerprintSchema,
  }),
]);
/** 出空景或者开场图。每一样都带着看到的那份指纹，有一样变了就都不提交。 */
export const pictureSubmissionSchema = z
  .strictObject({
    requestId: z.uuid(),
    items: z.array(pictureItemSchema).min(1).max(OPENINGS_AT_ONCE_MAX),
    /** 每一样几张。 */
    count: z.int().min(1).max(PICTURES_AT_ONCE_MAX),
    /** 另外要说的，例如“手里的伞是收着的”。照着一张改时，是要改哪里。 */
    note: textSchema()
      .max(PICTURE_NOTE_MAX_LENGTH, `最多写 ${PICTURE_NOTE_MAX_LENGTH} 个字`)
      .default(''),
    /** 每一张开场图里一共几个人，和舞台上的不一样时才写，多的是谁写在 note 里。null 是照舞台。 */
    peopleCount: z.int().min(1).max(PICTURE_PEOPLE_MAX).nullable().default(null),
    /** 照着出好的哪一张改。null 是重新画。 */
    reviseJobId: z.uuid().nullable().default(null),
  })
  .refine(
    ({ reviseJobId, items, note }) => !reviseJobId || (items.length === 1 && note !== ''),
    '照着一张改时，要写改哪里，一次只改一张',
  )
  .refine(
    ({ peopleCount, items }) =>
      peopleCount === null || items.every(({ kind }) => kind === 'opening'),
    '空景里没有人，不能写人数',
  )
  .refine(
    ({ items }) =>
      new Set(items.map((one) => (one.kind === 'plate' ? one.side : one.shotId))).size ===
      items.length,
    '同一样写了两次',
  );
export type PictureSubmission = z.input<typeof pictureSubmissionSchema>;

/**
 * 选一张，或者不用了（null）。replaces 是看到的那次选择的编号，没有选过是 null。空景不用自己出的，就回到地点的定稿图。
 */
const picked = {
  jobId: z.uuid().nullable(),
  replaces: z.uuid().nullable(),
  /** 改回去的时候用：照以前那一次选择的记，那时候就过期了的，改回去还是过期。 */
  restores: z.uuid().optional(),
};
export const pictureChoiceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plate'), side: z.enum(PLATE_SIDES), ...picked }),
  z.strictObject({ kind: z.literal('opening'), shotId: z.uuid(), ...picked }),
]);
export type PictureChoice = z.input<typeof pictureChoiceSchema>;

/** 出好的一张。都留着，随时能换回来。 */
export interface Picture {
  jobId: string;
  /** 网页上的编号，按生成的先后，从 1 开始。 */
  number: number;
  mediaId: string;
  width: number;
  height: number;
  createdAt: string;
  /** 实际发出去的提示词。 */
  prompt: string;
  note: string;
  /** 写了一共几个人的，没有写是 null。 */
  peopleCount: number | null;
  /** 出了之后变了什么，见 compareOpenings。 */
  changes: string[];
}
export interface PictureSlot {
  /** 不能出的原因。 */
  problem: string | null;
  fingerprint: string;
  /** 先出的在前。 */
  candidates: Picture[];
  /** 现在选的。choiceId 是那一次选择，没有选过是 null。 */
  choiceId: string | null;
  chosen: string | null;
  /** 选了之后变了什么。变了再选一次，就是看过、照样用。 */
  changes: string[];
}
export interface ScenePlate extends PictureSlot {
  side: PlateSide;
  /** 现在用的是哪一张。正面没有选过的，用地点的定稿图。 */
  current: (Plate & { width: number; height: number; isLocation: boolean }) | null;
}
export interface ShotOpening extends PictureSlot {
  shotId: string;
  /** 会画进去的人，从左到右。 */
  people: {
    characterId: string;
    name: string;
    /** 镜头的出场里没有写，但是照站位应该拍得到。 */
    isExtra: boolean;
  }[];
  /** 照着的空景和取景框。没有空景时为 null。 */
  plate: OpeningSnapshot['plate'] | null;
}
/** 一场戏的空景和开场图。 */
export interface ScenePictures {
  sceneId: string;
  workId: string;
  /** 照着舞台的第几版看的。比页面上的舞台旧时，指纹对不上，先不能出。 */
  stageVersion: number;
  /** 用哪台机器。没有接上出图的机器时为 null，原因在 problem 里。 */
  model: { id: string; label: string; where: string; free: boolean } | null;
  problem: string | null;
  plates: ScenePlate[];
  /** 先后和舞台的 shots 一样。 */
  openings: ShotOpening[];
  /** 这一场的出图任务，新的在前。 */
  jobs: Job[];
  budget: Budget;
  workerRunning: boolean;
}

/** 还在画的，怎么说。都有结果了为 null。 */
export function pictureActivity(
  jobs: readonly Job[],
): { text: string; tone: 'run' | 'warn' } | null {
  const activity = activityOf(jobs);
  if (!activity) return null;
  const count = jobs.filter(({ status }) => ACTIVE_STATUSES.includes(status)).length;
  return isIdle(activity)
    ? { text: `${count} 张等着，${ACTIVITY_LABELS[activity]}`, tone: 'warn' }
    : { text: `正在画 ${count} 张`, tone: 'run' };
}
