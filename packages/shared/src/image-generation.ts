import { z } from 'zod';
import type { ImageInfo } from './images.ts';
import { type Budget, fingerprintSchema, type Job, scenarioSchema } from './jobs.ts';
import type { ImagePurpose, ReferenceKind } from './settings.ts';
import { textSchema } from './text.ts';

/** 一次要画的是什么：角色的整张三视图，地点的全景，或者地点的其他角度。 */
export const IMAGE_TARGETS = ['sheet', 'wide', 'other'] as const;
export type ImageTarget = (typeof IMAGE_TARGETS)[number];
export const IMAGE_TARGET_LABELS: Record<ImageTarget, string> = {
  sheet: '三视图',
  wide: '全景',
  other: '其他角度',
};
export const TARGETS_OF: Record<ReferenceKind, readonly ImageTarget[]> = {
  look: ['sheet'],
  location: ['wide', 'other'],
};
/** 一张图能放进哪几个图位。三视图从左到右，正好是这三格，放进去时才裁开。 */
export const PURPOSES_OF_TARGET: Record<ImageTarget, readonly ImagePurpose[]> = {
  sheet: ['front', 'side', 'face'],
  wide: ['wide'],
  other: ['other'],
};

/**
 * 三视图的版式：正面和侧面窄，脸部特写宽，中间各有一条线。底图照它画，出好的图照它裁。
 * 由真接口试出来，见 docs/research/bedrock-image.md。
 */
export const SHEET_SIZE = { width: 1800, height: 1200 } as const;
export const SHEET_CELLS = [
  { purpose: 'front', left: 0, width: 500 },
  { purpose: 'side', left: 500, width: 500 },
  { purpose: 'face', left: 1000, width: 800 },
] as const satisfies readonly { purpose: ImagePurpose; left: number; width: number }[];

/** 底图：三视图照着它的结构画，衣服的长短和头发跟着它走。 */
export const SHEET_FIGURES = ['woman', 'man', 'child'] as const;
export const SHEET_OUTFITS = ['top', 'coat', 'skirt'] as const;
export const SHEET_HAIRS = ['short', 'long'] as const;
export interface SheetChoice {
  figure: (typeof SHEET_FIGURES)[number];
  outfit: (typeof SHEET_OUTFITS)[number];
  hair: (typeof SHEET_HAIRS)[number];
}
export const SHEET_LABELS = {
  figure: { woman: '女', man: '男', child: '孩子' },
  outfit: { top: '上衣和长裤', coat: '长外套', skirt: '裙子' },
  hair: { short: '短发', long: '长发' },
} as const satisfies { [Part in keyof SheetChoice]: Record<SheetChoice[Part], string> };
/** 男人没有裙子的底图。 */
export const hasSheet = ({ figure, outfit }: SheetChoice) =>
  !(figure === 'man' && outfit === 'skirt');
export const sheetName = ({ figure, outfit, hair }: SheetChoice) => `${figure}-${outfit}-${hair}`;
const sheetSchema = z
  .strictObject({
    figure: z.enum(SHEET_FIGURES),
    outfit: z.enum(SHEET_OUTFITS),
    hair: z.enum(SHEET_HAIRS),
  })
  .refine(hasSheet, '男人没有裙子的底图，请换一种');

/** 换颜色时常用的东西和颜色。没有的由人自己写。 */
export const RECOLOR_THINGS: readonly string[] = [
  '头发',
  '外套',
  '上衣',
  '毛衣',
  '裤子',
  '裙子',
  '鞋',
  '帽子',
  '墙',
  '天空',
];
export const RECOLOR_COLORS: readonly string[] = [
  '黑色',
  '白色',
  '灰色',
  '深蓝',
  '浅蓝',
  '红色',
  '酒红',
  '粉色',
  '橙色',
  '黄色',
  '墨绿',
  '浅绿',
  '紫色',
  '棕色',
  '米色',
  '金色',
];

/** 主人给一个造型选底图。null 是改回自动选的。后选的算数。 */
export const sheetPickSchema = z.strictObject({ sheet: sheetSchema.nullable() });
export type SheetPick = z.input<typeof sheetPickSchema>;

export const IMAGES_AT_ONCE_MAX = 4;
export const IMAGE_TEXT_MAX_LENGTH = 3000;
const promptSchema = (what: string) =>
  textSchema().max(IMAGE_TEXT_MAX_LENGTH, `${what}最多 ${IMAGE_TEXT_MAX_LENGTH} 个字符`);
const recolorSchema = (what: string) =>
  textSchema().min(1, `请选择${what}`).max(100, `${what}最多 100 个字符`);
const countSchema = z.int().min(1).max(IMAGES_AT_ONCE_MAX);

export const IMAGE_NOTE_MAX_LENGTH = 500;
/** 主人自己改过的提示词，原样发出去。 */
const manualPromptSchema = z.strictObject({
  description: promptSchema('描述').min(1, '请写要画什么'),
  /** 排在最前面的：画什么，图1 有什么用。 */
  layout: promptSchema('最前面的'),
  /** 排在最后面的画风、背景和质感。 */
  finish: promptSchema('最后面的'),
  avoid: promptSchema('不要出现的'),
});
export type ManualPrompt = z.infer<typeof manualPromptSchema>;
/** 出图。平时照现在的描述拼提示词。描述、价格和照着哪张图画，都由指纹核对。 */
export const imageSubmissionSchema = z
  .strictObject({
    requestId: z.uuid(),
    fingerprint: fingerprintSchema,
    target: z.enum(IMAGE_TARGETS),
    /** 用主人自己改过的提示词。null 是照描述拼。 */
    manual: manualPromptSchema.nullable(),
    /** 照着出好的哪一张、改哪里，中文写，例如“大衣再长一点”。 */
    revise: z
      .strictObject({
        jobId: z.uuid(),
        note: textSchema()
          .min(1, '请写想改哪里')
          .max(IMAGE_NOTE_MAX_LENGTH, `想改哪里最多 ${IMAGE_NOTE_MAX_LENGTH} 个字符`),
      })
      .nullable(),
    /** 主人去掉的参考图。没有去掉的都带上。 */
    without: z.array(z.uuid()).max(8).default([]),
    count: countSchema,
    scenario: scenarioSchema,
  })
  .refine(({ manual, revise }) => !(manual && revise), '改过的提示词和想改哪里只能有一样');
export type ImageSubmission = z.input<typeof imageSubmissionSchema>;

/** 给一张候选里的一样东西换颜色，得到新的候选，原来那张还在。三视图的三格一起变。 */
export const recolorSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
  /** 改哪一张，是它的任务编号。 */
  jobId: z.uuid(),
  /** 给什么换颜色，例如“头发”。 */
  thing: recolorSchema('给什么换颜色'),
  /** 换成什么颜色，例如“深蓝”。 */
  color: recolorSchema('换成什么颜色'),
  count: countSchema,
  scenario: scenarioSchema,
});
export type RecolorSubmission = z.input<typeof recolorSubmissionSchema>;

/** 把一张候选放进图位。三视图可以整套放，也可以只放其中几格。 */
export const imageChoiceSchema = z.strictObject({
  jobId: z.uuid(),
  slots: z
    .array(
      z.strictObject({
        purpose: z.enum(['front', 'side', 'face', 'wide', 'other']),
        /** 要换掉的图，也就是看到的那张。没有图时不传。 */
        replaces: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(3)
    .refine((slots) => new Set(slots.map(({ purpose }) => purpose)).size === slots.length),
});
export type ImageChoice = z.input<typeof imageChoiceSchema>;

/** 出好的一张图。都留着，随时可以放进图位。 */
export interface ImageCandidate {
  jobId: string;
  target: ImageTarget;
  image: ImageInfo & { id: string };
  modelLabel: string;
  simulated: boolean;
  /** 用自己部署的机器画的，不收钱。 */
  free: boolean;
  costCents: number;
  createdAt: string;
  /** 实际发出去的完整提示词。 */
  prompt: string;
  avoid: string;
  seed: number;
  /** 照着什么画的，例如“底图：女，长外套，长发”。 */
  basis: string;
  /** 另外带了哪几张参考图。 */
  references: string[];
  /** 图片模型自己改写之后、实际用的提示词。不改写的为 null。 */
  revisedPrompt: string | null;
  /** 主人这一次说的要改哪里。没有时为 null。 */
  note: string | null;
  /** 用的是主人自己改过的提示词。 */
  manual: boolean;
  /** 现在放在哪几个图位里。 */
  placed: ImagePurpose[];
}

/** 一种要画的图：现在能不能画，多少钱，默认的画法。 */
export interface ImageTargetQuote {
  target: ImageTarget;
  /** 不能画的原因。 */
  problem: string | null;
  /** 每张多少分，参考图全部带上的价格。 */
  cents: number;
  /** 照着出好的一张改，每张多少分。 */
  reviseCents: number;
  fingerprint: string;
  /** 默认排在最前面的。写法随底图画的是谁而不同；地点的三种都一样。 */
  layouts: Record<SheetChoice['figure'], string>;
  /** 默认排在最后面的。 */
  finish: string;
  /** 照着哪张图的画风。三视图照着底图，为 null。 */
  basis: string | null;
  /** 会另外带上的参考图，例如同一个人已经定稿的脸。主人能去掉。 */
  references: { mediaId: string; label: string }[];
  /** 每带一张，每张图多多少分。 */
  referenceCents: number;
}

/** 一个造型或地点的出图：用哪个模型，提示词，报价，候选和任务。 */
export interface ImageGeneration {
  model: {
    /** 存在设置里的编号。 */
    id: string;
    label: string;
    simulated: boolean;
    /** 真的画，但不收钱，例如自部署的。不用付费的确认。 */
    free: boolean;
    /** 用哪家的哪个区域。模拟的为 null。 */
    where: string | null;
    priceNote: string;
    /** 第一次用之前要说明的：内容会发到哪里、保留多久。没有要说的为 null。 */
    uploadNote: string | null;
    /** 选过的图片模型已经没有了，要重新选。这时 simulated 是 true，但不能出图。 */
    missing: boolean;
  };
  /** 描述里现在就能看出来的问题，例如要求像某个真人。有问题时不能出图。 */
  sourceProblem: string | null;
  draft: {
    /** 照现在的描述拼好的内容。 */
    description: string;
    /** 最近一次出图用的是主人自己改过的提示词，就接着用它。outdated：之后描述又改过，它没有跟着变。 */
    manual: (ManualPrompt & { outdated: boolean }) | null;
    /** 现在自动选的底图。 */
    sheet: SheetChoice;
    /** 主人自己选的底图，agent 出图也用它。没有选过，或者改回自动的，为 null。 */
    picked: SheetChoice | null;
    /** 固定的不要出现的。 */
    avoid: string;
  };
  targets: ImageTargetQuote[];
  /** 换颜色每张多少分。模型做不了时为 null。 */
  recolor: { cents: number; problem: string | null; fingerprint: string } | null;
  /** 新的在前。 */
  candidates: ImageCandidate[];
  /** 出图的全部任务，新的在前。以前先整理提示词的也在里面。 */
  jobs: Job[];
  budget: Budget;
  workerRunning: boolean;
}
