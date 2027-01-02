import { z } from 'zod';
import type { Archived } from './archive.ts';
import type { Activity, Budget } from './jobs.ts';
import { SPEAKINGS, type Speaking } from './shots.ts';
import { INTEGER_MAX, saveIdSchema, textSchema, versionSchema } from './text.ts';
import { type VideoMode, videoModelSchema, videoModeSchema } from './video-models.ts';

/** 做什么，建好后不能改：漫剧跟着剧本走，MV 跟着一首歌走，见 ADR 0039。 */
export const WORK_KINDS = ['series', 'mv'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
export const WORK_KIND_LABELS: Record<WorkKind, string> = { series: '漫剧', mv: 'MV' };

/** 画幅，建好后不能改。 */
export const ASPECT_RATIOS = ['16:9', '9:16'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export const ASPECT_RATIO_LABELS: Record<AspectRatio, string> = {
  '16:9': '横屏 16:9',
  '9:16': '竖屏 9:16',
};

/** 画风类型。anime 是二维的。要分开：提示词里写明二维还是三维，写错了，角色和背景就是两种画法。 */
export const STYLE_TYPES = ['anime', 'anime_3d', 'realistic'] as const;
export type StyleType = (typeof STYLE_TYPES)[number];
export const STYLE_TYPE_LABELS: Record<StyleType, string> = {
  anime: '动漫',
  anime_3d: '三维动画',
  realistic: '真人风格',
};
/** 说的是要三维。前面写着“不要”“不是”的不算。只用来提醒，不替主人改。 */
const SAYS_3D = /(?<!(?:不是|不要|不用|并非)[^，。；、,;\n]{0,6})(?:3d|三维|建模)/i;
/** 选了二维的“动漫”，画风描述写的却是三维。没有要说的为空。 */
export const styleReminder = (type: StyleType, description: string): string =>
  type === 'anime' && SAYS_3D.test(description)
    ? '画风描述里写着三维，画风类型选的却是“动漫”，图会照二维的画。要三维建模的角色，请把画风类型换成“三维动画”'
    : '';

export const WORK_NAME_MAX_LENGTH = 100;
export const STYLE_DESCRIPTION_MAX_LENGTH = 2000;
export const BUDGET_LIMIT_MAX_CENTS = INTEGER_MAX;

const editableFields = {
  name: textSchema()
    .min(1, '请填写作品名称')
    .max(WORK_NAME_MAX_LENGTH, `作品名称最多 ${WORK_NAME_MAX_LENGTH} 个字符`),
  styleType: z.enum(STYLE_TYPES, '请选择画风类型'),
  styleDescription: textSchema().max(
    STYLE_DESCRIPTION_MAX_LENGTH,
    `画风描述最多 ${STYLE_DESCRIPTION_MAX_LENGTH} 个字符`,
  ),
  /** 预算上限，单位是分。null 表示暂不设置。 */
  budgetLimitCents: z
    .int('预算上限必须是以分为单位的整数')
    .min(0, '预算上限不能小于 0')
    .max(BUDGET_LIMIT_MAX_CENTS, '预算上限过大')
    .nullable(),
  /** 默认的视频模型，取自 /api/video-models。 */
  videoModel: videoModelSchema,
  /** 默认的生成方式，每次提交时可以改。模型没有这种方式时不起作用。 */
  videoMode: videoModeSchema,
  /** 视频拍好之后自动补现场声，见 ADR 0030。平常是关的。 */
  fillsSound: z.boolean(),
  /** 有台词的镜头平常怎么拍，见 ADR 0032。 */
  speaking: z.enum(SPEAKINGS),
};

export const newWorkInputSchema = z.strictObject({
  /** 由界面生成，重试时不变。同一个编号只会建一部作品。 */
  requestId: z.uuid(),
  /** 不写是漫剧。MV 只有一集，建作品时一起建好。 */
  kind: z.enum(WORK_KINDS).optional(),
  ...editableFields,
  aspectRatio: z.enum(ASPECT_RATIOS, '请选择画幅'),
  budgetLimitCents: editableFields.budgetLimitCents.optional(),
  videoModel: editableFields.videoModel.optional(),
  videoMode: editableFields.videoMode.optional(),
  fillsSound: editableFields.fillsSound.optional(),
  speaking: editableFields.speaking.optional(),
});
export type NewWorkInput = z.input<typeof newWorkInputSchema>;

/** 只传要改的字段。没有 aspectRatio，因此传了画幅会被当作无效输入拒绝。 */
export const workChangesSchema = z
  .strictObject({
    version: versionSchema,
    saveId: saveIdSchema,
    ...z.object(editableFields).partial().shape,
  })
  .refine((input) => Object.keys(input).length > 2, '没有要修改的内容');
export type WorkChanges = z.input<typeof workChangesSchema>;

export interface Work {
  id: string;
  name: string;
  kind: WorkKind;
  aspectRatio: AspectRatio;
  styleType: StyleType;
  styleDescription: string;
  budgetLimitCents: number | null;
  /** 默认的视频模型。单个生成段可以另选。 */
  videoModel: string;
  /** 默认的生成方式。 */
  videoMode: VideoMode;
  /** 视频拍好之后自动补现场声。 */
  fillsSound: boolean;
  /** 有台词的镜头平常怎么拍。单个生成段可以另选。 */
  speaking: Speaking;
  /** 每次修改加 1。修改时要带上读到的版本号。 */
  version: number;
  /** 产生当前版本的那次保存的编号。新建时就是 requestId。 */
  saveId: string;
  createdAt: string;
  updatedAt: string;
  /** 什么时候归档的，没有归档为 null。归档之后内容不能改。 */
  archivedAt: string | null;
}

/** 剧本里的一集做到哪里了。 */
export interface ScriptStep {
  /** script_episodes 的编号。 */
  id: string;
  /** 在那份剧本里是第几集。 */
  order: number;
  title: string;
  /**
   * new：还没有拆；splitting：正在拆；failed：没有拆成；draft：拆好了，还没确认；
   * confirmed：已经确认，建成了 episodeId 那一集。
   */
  state: 'new' | 'splitting' | 'failed' | 'draft' | 'confirmed';
  episodeId: string | null;
  /** episodeId 那一集现在用的就是它，没有换成别的剧本。 */
  isCurrent: boolean;
}

/** 顶栏要显示的内容：在哪部作品的哪一集，每一步做到哪里，预算还剩多少。 */
export interface WorkSummary {
  work: { id: string; name: string; kind: WorkKind };
  /** MV 的歌，没有选时为 null；漫剧没有这一项。 */
  song?: { name: string; isTimed: boolean } | null;
  /** 归档了的才有：只能看，不能改。 */
  archived: Archived | null;
  /** 按先后排列。 */
  episodes: { id: string; title: string }[];
  /** 使用中的造型和地点里，有几个已经定稿。还没有造型的角色也算一个没做好的。 */
  references: { approved: number; total: number };
  /** 还没有定稿的标准音、挡着镜头的人有几个，挡着几个镜头。都好了的、用不到的是 0。 */
  voices: { missing: number; shots: number };
  /** 导入的剧本里的每一集，新导入的在前，同一份里按先后。 */
  scripts: ScriptStep[];
  budget: Budget;
  /** 有任务正在进行，花费还会变。 */
  active: Activity | null;
}
