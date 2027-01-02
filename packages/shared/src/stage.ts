import { z } from 'zod';
import type { ShotSize } from './shots.ts';
import { saveIdSchema, textSchema, versionSchema } from './text.ts';
import type { AspectRatio } from './works.ts';

/*
 * 舞台：一场戏里人站在哪里、朝哪边，全场共用；每个镜头只有自己的机位和姿势。见 ADR 0033。
 *
 * 坐标和白模一样，单位是米：x 往右，z 朝着正面的镜头，空景在 z 小的那一边。
 */

/** 小人能用的颜色，和白模的一样。灰的分不出来，不给人用。 */
export const STAGE_COLORS = [
  ...(['tan', 'navy', 'orange', 'white', 'green', 'purple', 'red', 'yellow'] as const),
  ...(['blue', 'pink', 'brown', 'black'] as const),
];
/** 开场那一刻的姿势。没有的由 agent 自己摆关节。 */
export const STAGE_POSES = [
  ...(['stand', 'bow', 'headDown', 'lookUp', 'point', 'reach', 'offer', 'clasp'] as const),
  ...([
    'armsCrossed',
    'handsOnHips',
    'guard',
    'crouch',
    'kneel',
    'kneelBoth',
    'sit',
    'lie',
  ] as const),
];
export type StagePose = (typeof STAGE_POSES)[number];
export const STAGE_POSE_LABELS: Record<StagePose, string> = {
  stand: '站着',
  bow: '弯腰',
  headDown: '低头',
  lookUp: '仰头',
  point: '指着前面',
  reach: '伸手去够',
  offer: '双手递东西',
  clasp: '抱拳',
  armsCrossed: '抱着胳膊',
  handsOnHips: '叉腰',
  guard: '架着拳',
  crouch: '蹲着',
  kneel: '单膝跪',
  kneelBoth: '双膝跪',
  sit: '坐着',
  lie: '躺着',
};
export const STAGE_ITEMS = ['staff', 'blade', 'stick', 'jar', 'ball', 'box'] as const;
export type StageItem = (typeof STAGE_ITEMS)[number];
export const STAGE_ITEM_LABELS: Record<StageItem, string> = {
  staff: '长棍',
  blade: '刀剑',
  stick: '短棒',
  jar: '罐子',
  ball: '球',
  box: '盒子',
};

/** 离中间最多多远。 */
export const STAGE_FAR = 20;
export const STAGE_NOTE_MAX_LENGTH = 500;
/** 一场最多站几个人，和白模一样，再多就认不出谁是谁。 */
export const STAGE_PEOPLE_MAX = 8;
/** 机位的几项各能调多少，网页上的滑块和检查用同一份。 */
export const STAGE_CAMERA_LIMITS = {
  angle: { min: -180, max: 180 },
  distance: { min: 0.8, max: 15 },
  height: { min: 0.2, max: 6 },
  lens: { min: 18, max: 100 },
  aimHeight: { min: 0, max: 3 },
} as const;

const place = z.number().min(-STAGE_FAR).max(STAGE_FAR);
/** 度：0 朝右，90 背对镜头那一边，180 朝左，270 朝着镜头。 */
const facing = z.number().min(0).max(360);
const limited = (name: keyof typeof STAGE_CAMERA_LIMITS) =>
  z.number().min(STAGE_CAMERA_LIMITS[name].min).max(STAGE_CAMERA_LIMITS[name].max);

const stagePersonSchema = z.strictObject({
  characterId: z.uuid(),
  x: place,
  z: place,
  facing,
  /** 多高，单位是米。 */
  height: z.number().min(0.6).max(3),
  color: z.enum(STAGE_COLORS),
});
export type StagePerson = z.infer<typeof stagePersonSchema>;

const stageCameraSchema = z.strictObject({
  /** 对着谁，几个人时对着他们中间。空的对着舞台中间。人挪了，镜头跟着。 */
  aims: z.array(z.uuid()).max(STAGE_PEOPLE_MAX),
  /** 对着多高的地方。 */
  aimHeight: limited('aimHeight'),
  /** 从哪一边拍，度：0 是正面，往右绕是正的。 */
  angle: limited('angle'),
  distance: limited('distance'),
  /** 镜头离地多高。 */
  height: limited('height'),
  /** 焦距，和全画幅相机一样。 */
  lens: limited('lens'),
});
export type StageCamera = z.infer<typeof stageCameraSchema>;

/** 自己摆的关节，写法和白模的 pose 一样，由白模那边核对。 */
const jointsSchema = z.record(z.string().max(20), z.record(z.string().max(20), z.number()));
const stageActorSchema = z.strictObject({
  characterId: z.uuid(),
  pose: z.enum(STAGE_POSES),
  joints: jointsSchema.optional(),
  item: z.enum(STAGE_ITEMS).optional(),
  /** 这个镜头里他挪到了别处，或者转了身。不写就在舞台上站的地方。 */
  x: place.optional(),
  z: place.optional(),
  facing: facing.optional(),
  /** 这个镜头里他不在，例如还没有进来。不写就在：镜头照得到的地方站着人，画面里就要有他。 */
  away: z.literal(true).optional(),
});
export type StageActor = z.infer<typeof stageActorSchema>;

/** 取景框：开场图的背景是空景里的哪一块，按空景的宽和高算，0 到 1。高照画幅算。 */
const unit = z.number().min(0).max(1);
export const PLATE_CROP_MIN = 0.15;
const plateCropSchema = z.strictObject({
  x: unit,
  y: unit,
  width: z.number().min(PLATE_CROP_MIN).max(1),
});
export type PlateCrop = z.infer<typeof plateCropSchema>;
const stagePlateSchema = z.strictObject({
  /** 用哪一面的空景。不写就看机位在哪一边。 */
  side: z.enum(['front', 'back']).optional(),
  /** 不写就照机位算一个，见 @green-fruit/previz 的 framePlate。 */
  crop: plateCropSchema.optional(),
});
export type StagePlate = z.infer<typeof stagePlateSchema>;

const stageShotSchema = z.strictObject({
  shotId: z.uuid(),
  camera: stageCameraSchema,
  plate: stagePlateSchema.optional(),
  /** 这个镜头里各人的姿势。没有写到的站着。 */
  actors: z.array(stageActorSchema).max(STAGE_PEOPLE_MAX),
});
export type StageShot = z.infer<typeof stageShotSchema>;

const areUnique = (ids: readonly string[]) => new Set(ids).size === ids.length;
const stageFields = {
  /** 主人写的“想怎么站”，给 agent 看。 */
  note: textSchema().max(STAGE_NOTE_MAX_LENGTH, `最多写 ${STAGE_NOTE_MAX_LENGTH} 个字`),
  people: z
    .array(stagePersonSchema)
    .max(STAGE_PEOPLE_MAX, `舞台上最多 ${STAGE_PEOPLE_MAX} 个人`)
    .refine((list) => areUnique(list.map((one) => one.characterId)), '同一个人写了两次'),
  shots: z
    .array(stageShotSchema)
    .max(500)
    .refine((list) => areUnique(list.map((one) => one.shotId)), '同一个镜头写了两次'),
};
export interface StageContent {
  note: string;
  people: StagePerson[];
  shots: StageShot[];
}
/** 数据库里存的：只有摆过的。暂时不出场的人、不在这一场的镜头也留着，回来时还是原来的样子。 */
export interface StoredStage extends StageContent {
  /** 上一次给各段写的开场站位。 */
  blockings: Record<string, string>;
}
/** 只写改了的。people 和 shots 按编号对，没有写到的不变。什么都不写，就只是照现在的舞台写好开场站位。 */
export const stageChangesSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  note: stageFields.note.optional(),
  people: stageFields.people.optional(),
  shots: stageFields.shots.optional(),
  /** 改回去的时候用：整份换成以前存的，不按编号合。开场站位的文字另外改回去，这里不写。 */
  restores: z
    .strictObject({
      ...stageFields,
      // 暂时不出场的也在里面，所以可能不止舞台上放得下的那几个。
      people: z.array(stagePersonSchema).max(200),
      blockings: z.record(z.uuid(), z.string()),
    })
    .optional(),
});

/** 舞台上的一个人，加上给人看的。 */
export interface StageCharacter {
  characterId: string;
  name: string;
  /** 小图，没有时为 null。 */
  imageId: string | null;
}
export interface StageShotInfo {
  shotId: string;
  segmentId: string;
  number: number;
  durationMs: number;
  size: ShotSize | null;
  action: string;
  /** 镜头里写着出场的人。 */
  cast: string[];
  /** 所在的一段有白模。拍的时候照白模，不照舞台。 */
  hasPreviz: boolean;
}
/** 一场戏的舞台。没有摆过时，内容是程序先排的，arranged 为 false。 */
export interface Stage extends StageContent {
  sceneId: string;
  workId: string;
  episodeId: string;
  /** 例如“第 2 场 · 天台 · 黄昏”。 */
  label: string;
  aspectRatio: AspectRatio;
  version: number;
  saveId: string;
  arranged: boolean;
  /** 自己摆过机位或者姿势的镜头。别的照景别现排，景别改了、人挪了就跟着变。 */
  placed: string[];
  /** 摆过之后加的、改过出场的镜头：开场站位还没有照舞台写，再存一次就写好。镜头的编号。 */
  unwritten: number[];
  /** 这一场出场的全部人，先后和 people 一样。 */
  characters: StageCharacter[];
  /** 这一场的全部镜头，先后和 shots 一样。 */
  infos: StageShotInfo[];
}
/**
 * 现在拍的话，开场谁站哪里靠什么告诉视频模型。站位图本身从来不发：
 * - opening：从选好的开场图开始拍，照那张图。
 * - previz：照着白模拍。
 * - text：写成一句“开场站位”，放进提示词。
 * - textAndEnglish：那一句和英文的拍摄说明都发。
 * - english：写了“开场站位”，可是这一次的提示词只能有英文，那一句不发，照英文的拍摄说明。
 * - englishOnly：“开场站位”是空的，照英文的拍摄说明。不能劝人去填：填了英文就对不上，不拿去拍了。
 * - empty：“开场站位”是空的，也没有用上英文，什么都没有告诉它。
 */
export type StandingSource =
  'opening' | 'previz' | 'text' | 'textAndEnglish' | 'english' | 'englishOnly' | 'empty';
/** 一段的站位怎样告诉模型。 */
export interface SegmentStanding {
  /** 这一段的镜头，先后和舞台上的一样。“开场站位”只说第一个镜头。 */
  shotIds: string[];
  source: StandingSource;
  /** 提示词里用了英文的拍摄说明的镜头。照白模、照开场图的不看它。 */
  inEnglish: string[];
  /** 存着的“开场站位”。 */
  blocking: string;
  /** 从第几张开场图开始拍，不从它开始的是 null。 */
  opening: number | null;
}

/** 存好之后，顺带写了哪几段的开场站位。before 和两个编号给“改回去”用。 */
export interface SavedStage extends Stage {
  /** 存之前的整份。 */
  before: StoredStage;
  wrote: {
    segmentId: string;
    shots: number[];
    before: string;
    after: string;
    saveId: string;
    beforeSaveId: string;
  }[];
  /** 没有换的：主人自己写的，已经拍过的，或者写了英文的拍摄说明的。镜头的编号。 */
  kept: { shots: number[]; why: 'written' | 'filmed' | 'english' }[];
}
