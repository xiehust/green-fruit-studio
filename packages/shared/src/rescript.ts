import { z } from 'zod';
import type { SegmentLimits } from './breakdown.ts';
import type { KnownSettings } from './breakdown-check.ts';
import { fingerprintSchema } from './jobs.ts';
import { SCRIPT_EPISODE_MAX_LENGTH, type Span } from './script.ts';
import type { TextPiece } from './script-diff.ts';
import { SETTING_NAME_MAX_LENGTH } from './settings.ts';
import { SCENE_TIME_MAX_LENGTH, SHOT_ACTION_MAX_LENGTH } from './shot-texts.ts';
import {
  CAMERA_MOVES,
  EPISODE_TITLE_MAX_LENGTH,
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  type Line,
  SHOT_CAST_MAX,
  SHOT_DURATION_MAX_MS,
  SHOT_LINES_MAX,
  SHOT_SIZES,
  type ShotContent,
} from './shots.ts';
import { textSchema } from './text.ts';

/**
 * 换剧本：把新旧两份原文的差异，落到已经确认的一集里具体的台词、动作、场和镜头，由人逐处决定
 * （ADR 0002、0017）。planRescript 找出要决定的，applyRescript 按决定算出改好的一集，都是纯函数。
 */

// ---- 现在的一集 ----

export interface SourceLine extends Span {
  lineId: string;
  paragraph: number;
}
/**
 * 上次换剧本时选了“保持原样”的一段：镜头还是照着这份旧的原文，不是现在剧本里的。以后换回来时，
 * 靠它认出镜头本来就对得上，不再提。
 */
export interface FormerParagraph {
  /** 现在的剧本里对应哪一段。已经没有这一段时为 null。 */
  paragraph: number | null;
  text: string;
  lines: (Span & { lineId: string })[];
}
/** 镜头对应现在这份剧本的哪里。 */
export interface ShotSource {
  paragraphs: number[];
  lines: SourceLine[];
  /** 从剧本来的动作。主人在拆分稿里改写过的，或者不知道有没有改写过时为 null。 */
  action: string | null;
  former: FormerParagraph[];
}

export interface RescriptShot extends ShotContent {
  id: string;
  number: number;
  segmentId: string;
  version: number;
  /** 手工加的镜头没有出处，换剧本时一个字都不动。 */
  source: ShotSource | null;
}
export interface RescriptScene {
  id: string;
  locationId: string;
  location: string;
  time: string;
  version: number;
  shots: RescriptShot[];
}
export interface RescriptEpisode {
  title: string;
  version: number;
  scenes: RescriptScene[];
}
export interface EpisodeText {
  title: string;
  /** 第 n 段是 paragraphs[n - 1]。 */
  paragraphs: string[];
}

export interface RescriptInput {
  old: EpisodeText;
  next: EpisodeText;
  episode: RescriptEpisode;
  known: KnownSettings;
  /** 原文里对角色的其他写法：在拆分稿里改名之前的称呼。 */
  written: { name: string; characterId: string }[];
  /** 以前用过的剧本里没有做成镜头的段落。又出现时，已经知道不用拍，不再问。 */
  omitted: string[];
  /** 新镜头按它分成生成段。 */
  limits: SegmentLimits;
}

// ---- 要决定的一处 ----

/** follow：照新的改；keep：保持原样；own：我自己来。 */
export const RESCRIPT_CHOICES = ['follow', 'keep', 'own'] as const;
export type RescriptChoice = (typeof RESCRIPT_CHOICES)[number];

/** 为什么不能照新的改，要人自己来。 */
export type RescriptProblem =
  /** 冒号前面是不认识的人，或者分不清是谁。 */
  | 'speaker'
  /** 台词中间多了括号或引号外面的字，分不清要不要念。 */
  | 'aside'
  /** 可能多了另一个人的话。 */
  | 'colon'
  /** 一段里混着叙述和几个人的话，靠符号分不清哪些字归哪里。after 和 before 一样，不给建议。 */
  | 'mixed'
  /** 改完的台词多了引号、冒号或者称呼，或者只剩几个字。after 是建议，要人核对。 */
  | 'doubtful'
  | 'long'
  /** 括号里的说明变了，但是语气不是照着它写的。 */
  | 'tone'
  /** 动作是主人改写过的。 */
  | 'rewritten'
  /** 动作不是照抄原文的，程序不知道该改哪几个字。 */
  | 'paraphrased'
  /** 标题的写法认不准，或者时间、地点是主人改过的。 */
  | 'heading'
  /** 镜头里只有一部分挪了地方。 */
  | 'partial'
  /** 一段拆给了几个镜头，段里的先后变了。 */
  | 'within';

interface ChangeBase {
  /** 由台词、镜头或段落的编号组成。镜头在别处改过之后也不变。 */
  key: string;
  /** 对应旧的和新的哪几段。 */
  old: number[];
  next: number[];
  choices: RescriptChoice[];
  /** 不决定就算哪一种。没有默认的必须决定。 */
  preset: RescriptChoice | null;
  problems: RescriptProblem[];
}
export type LineWords = Omit<Line, 'id' | 'pauseMs' | 'delivery'>;
export type TitleChange = ChangeBase & { kind: 'title'; before: string; after: string };
export type SceneChange = ChangeBase & {
  kind: 'scene';
  sceneId: string;
  before: { location: string; time: string };
  /** 照新的改之后。problems 里有 heading 时只是建议。 */
  after: { location: string; time: string };
};
export type LineChange = ChangeBase & {
  kind: 'line';
  shotId: string;
  lineId: string;
  before: LineWords;
  /** problems 不为空时只是建议，不能直接照着改。 */
  after: LineWords;
  /** 主人在镜头里改过这一句，和旧剧本已经不同。 */
  edited: boolean;
};
export type LineGoneChange = ChangeBase & {
  kind: 'line_gone';
  shotId: string;
  lineId: string;
  before: LineWords;
};
/** 原来的一段里多出来的话。 */
export type LineAddedChange = ChangeBase & {
  kind: 'line_added';
  shotId: string;
  paragraph: number;
  /** characterId 为空字符串时，不知道是谁说的。 */
  after: LineWords;
};
export type ActionChange = ChangeBase & {
  kind: 'action';
  shotId: string;
  before: string;
  /** 不能照着改时为 null。 */
  after: string | null;
  /** 照着改时换掉的几处。和同一个镜头别处的决定合起来时用，见 combineActions。 */
  edits: ActionEdit[] | null;
};
/** 动作里要换掉的一处，位置按现在的动作算。 */
export interface ActionEdit extends Span {
  text: string;
}
/** 镜头对应的几段都删掉了。 */
export type ShotGoneChange = ChangeBase & { kind: 'shot_gone'; shotId: string };
export type AddedChange = ChangeBase & {
  kind: 'added';
  /** 建议放在哪里。这一集一场都没有时为 null。 */
  place: ShotPlace | null;
  /** 程序按原文先摆好的，主人改过才用。只有一个标题时没有新镜头，可以直接照着改。 */
  draft: OwnShots;
  /** 最后一个标题后面已有的镜头，照新剧本也在这新的一场里。建了新的一场，它们就挪进去。 */
  joins: string[];
};
/** 换了先后，或者换了场。整场一起挪时 shotIds 是这一场的全部镜头。 */
export type MovedChange = ChangeBase & {
  kind: 'moved';
  /** heading：镜头的段落没有挪，是标题删掉或挪动了，照新剧本它在另一场。 */
  cause: 'moved' | 'heading';
  shotIds: string[];
  sceneId: string | null;
  /** 挪到哪里。挪整场时是哪一场的后面，null 是最前。 */
  to: ShotPlace | null | { afterSceneId: string | null };
  /** 会离开合成的一段的镜头。 */
  splits: string[];
};
/** 只是一个镜头里几句台词的先后变了。 */
export type LineOrderChange = ChangeBase & {
  kind: 'line_order';
  shotId: string;
  /** 台词按新的先后。 */
  lineIds: string[];
};
export type RescriptChange =
  | TitleChange
  | SceneChange
  | LineChange
  | LineGoneChange
  | LineAddedChange
  | ActionChange
  | ShotGoneChange
  | AddedChange
  | MovedChange
  | LineOrderChange;

/** 改了，但是不用决定的，和为什么。也都列出来。 */
export type UnaffectedReason =
  /** 已经和新的一样。 */
  | 'already'
  /** 原来就没有做成镜头。 */
  | 'no_shot'
  /** 集名，另外问。 */
  | 'title'
  /** 这句台词主人已经从镜头里删掉了。 */
  | 'line_removed'
  /** 只是标点或空白，不影响台词和动作。 */
  | 'marks'
  /** 只是原来就没有人念的字，例如招牌上的字。 */
  | 'unspoken'
  /** 只是一个镜头里面的先后，没有台词受影响。 */
  | 'inside_shot'
  /** 标题删掉了，前面也没有别的场，镜头留在原来的场。 */
  | 'no_heading'
  /** 标题删掉或挪走了，它后面的镜头要进新的一场，在那里一起问。 */
  | 'heading_asked';
export interface Unaffected {
  old: number | null;
  next: number | null;
  reason: UnaffectedReason;
}

/** 左右对照的一行。 */
export interface RescriptRow {
  old: number | null;
  next: number | null;
  kind: 'same' | 'edited' | 'added' | 'deleted';
  moved: boolean;
  /** 改了字的，逐字的差异。 */
  pieces: TextPiece[] | null;
}

export interface RescriptPlan {
  rows: RescriptRow[];
  changes: RescriptChange[];
  unaffected: Unaffected[];
}

/** 新镜头放在哪里：哪一场的哪个镜头后面，null 是这一场的最前。 */
export interface ShotPlace {
  sceneId: string;
  after: string | null;
}

// ---- 决定 ----

const text = (label: string, max: number) => textSchema().max(max, `${label}最多 ${max} 个字符`);
const nameSchema = text('称呼', SETTING_NAME_MAX_LENGTH).min(1, '请填写称呼');
const paragraphSchema = z.int().positive().max(SCRIPT_EPISODE_MAX_LENGTH);
/** 作品里已有的角色，或者新角色的称呼。 */
const characterSchema = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ name: nameSchema }),
]);
export type CharacterRef = z.infer<typeof characterSchema>;

const ownLineSchema = z.strictObject({
  character: characterSchema,
  text: text('台词', LINE_TEXT_MAX_LENGTH)
    .min(1, '台词不能为空')
    .refine((value) => !/[\r\n]/.test(value), '一句台词不能换行，请拆成两句'),
  tone: text('语气', LINE_TONE_MAX_LENGTH),
  offscreen: z.boolean(),
});
export type OwnLine = z.infer<typeof ownLineSchema>;

const ownShotSchema = z.strictObject({
  paragraphs: z.array(paragraphSchema).max(1000),
  durationMs: z
    .int('时长必须是数字')
    .min(100, '时长至少 0.1 秒')
    .max(SHOT_DURATION_MAX_MS, '时长过长')
    .multipleOf(100, '时长最多一位小数'),
  size: z.enum(SHOT_SIZES).nullable(),
  cameraMove: z.enum(CAMERA_MOVES).nullable(),
  action: text('动作', SHOT_ACTION_MAX_LENGTH),
  cast: z.array(characterSchema).max(SHOT_CAST_MAX, `一个镜头最多 ${SHOT_CAST_MAX} 个角色`),
  lines: z.array(ownLineSchema).max(SHOT_LINES_MAX, `一个镜头最多 ${SHOT_LINES_MAX} 句台词`),
  /** 动作是主人自己写的。以后再换剧本时，程序不替他改。 */
  isRewritten: z.boolean(),
});
export type OwnShot = z.infer<typeof ownShotSchema>;

const ownShotsSchema = z.strictObject({
  /** 为 null 时只能是新的一场，放在最后。 */
  place: z.strictObject({ sceneId: z.uuid(), after: z.uuid().nullable() }).nullable(),
  /** 不用拍的段落。其余的每一段都要放进某个镜头。 */
  skipped: z.array(paragraphSchema).max(1000),
  /** scene 为 null 的放在 place；不为 null 的是新的一场，接在 place 那一场后面。 */
  groups: z
    .array(
      z.strictObject({
        scene: z
          .strictObject({
            location: text('地点', SETTING_NAME_MAX_LENGTH).min(1, '请填写新的一场在哪里'),
            time: text('时间和光线', SCENE_TIME_MAX_LENGTH),
          })
          .nullable(),
        /** 只有后面已有的镜头要挪进来时可以是空的。 */
        shots: z.array(ownShotSchema).max(100),
      }),
    )
    .max(50),
});
export type OwnShots = z.infer<typeof ownShotsSchema>;

/** 自己写的内容，按差异的种类填其中一项。 */
const ownSchema = z.union([
  z.strictObject({ title: text('标题', EPISODE_TITLE_MAX_LENGTH) }),
  z.strictObject({
    scene: z.strictObject({
      location: text('地点', SETTING_NAME_MAX_LENGTH).min(1, '请填写地点'),
      time: text('时间和光线', SCENE_TIME_MAX_LENGTH),
    }),
  }),
  /** 换成这几句。第一句沿用原来的编号，所以原来的配音还在；一句都没有就是删掉。 */
  z.strictObject({ lines: z.array(ownLineSchema).max(SHOT_LINES_MAX) }),
  /** 整个动作。同一个镜头别处的动作也要改时，合在一起；改到了同一个地方就要写成一样的。 */
  z.strictObject({ action: text('动作', SHOT_ACTION_MAX_LENGTH) }),
  z.strictObject({ shots: ownShotsSchema }),
]);
export type OwnContent = z.infer<typeof ownSchema>;

export const rescriptDecisionSchema = z.strictObject({
  key: z.string().min(1).max(200),
  choice: z.enum(RESCRIPT_CHOICES),
  own: ownSchema.optional(),
});
export type RescriptDecision = z.infer<typeof rescriptDecisionSchema>;

export const RESCRIPT_DECISIONS_MAX = 2000;
const decisionsSchema = z.array(rescriptDecisionSchema).max(RESCRIPT_DECISIONS_MAX);
export const rescriptPreviewSchema = z.strictObject({
  scriptEpisodeId: z.uuid(),
  decisions: decisionsSchema,
  /** 决定时看的那份对照。之后别处又改过这一集就对不上，免得盖掉刚存好的。 */
  seen: fingerprintSchema,
});
export const rescriptConfirmSchema = z.strictObject({
  requestId: z.uuid(),
  scriptEpisodeId: z.uuid(),
  decisions: decisionsSchema,
  /** 确认的人看到的那份预览。这一集、候选或定稿在别处变过就对不上，一处都不改。 */
  fingerprint: fingerprintSchema,
});

/** 决定不成立，message 可以直接显示。 */
export class RescriptError extends Error {}
