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

/** 换颜色时常用的东西和颜色，选中文就行，发出去的是英文。别的由人自己写英文。 */
export const RECOLOR_THINGS: Readonly<Record<string, string>> = {
  头发: 'hair',
  外套: 'coat',
  上衣: 'shirt',
  毛衣: 'sweater',
  裤子: 'trousers',
  裙子: 'skirt',
  鞋: 'shoes',
  帽子: 'hat',
  墙: 'wall',
  天空: 'sky',
};
export const RECOLOR_COLORS: Readonly<Record<string, string>> = {
  黑色: 'black',
  白色: 'white',
  灰色: 'grey',
  深蓝: 'dark navy blue',
  浅蓝: 'light blue',
  红色: 'red',
  酒红: 'burgundy',
  粉色: 'pink',
  橙色: 'orange',
  黄色: 'yellow',
  墨绿: 'dark green',
  浅绿: 'light green',
  紫色: 'purple',
  棕色: 'brown',
  米色: 'beige',
  金色: 'blonde gold',
};

export const IMAGES_AT_ONCE_MAX = 4;
export const IMAGE_TEXT_MAX_LENGTH = 3000;
const promptSchema = (what: string) =>
  textSchema().max(IMAGE_TEXT_MAX_LENGTH, `${what}最多 ${IMAGE_TEXT_MAX_LENGTH} 个字符`);
const recolorSchema = (what: string) =>
  textSchema().min(1, `请选择${what}`).max(100, `${what}最多 100 个字符`);
const countSchema = z.int().min(1).max(IMAGES_AT_ONCE_MAX);

export const IMAGE_NOTE_MAX_LENGTH = 500;
/** 主人自己改过的英文，原样发出去。 */
const manualPromptSchema = z.strictObject({
  description: promptSchema('描述').min(1, '请写要画什么'),
  /** 排在最前面的画什么、什么画风。 */
  layout: promptSchema('最前面的'),
  /** 排在最后面的背景和质感。 */
  finish: promptSchema('最后面的'),
  avoid: promptSchema('不要出现的'),
});
export type ManualPrompt = z.infer<typeof manualPromptSchema>;
/**
 * 出图。平时用自动整理的英文：还没有整理过，或者描述后来改过，就先整理再出图，一起报价、一起提交。
 * 价格、照着哪张图画、要不要先整理，都由指纹核对。
 */
export const imageSubmissionSchema = z
  .strictObject({
    requestId: z.uuid(),
    fingerprint: fingerprintSchema,
    target: z.enum(IMAGE_TARGETS),
    /** 用主人自己改过的英文。null 是自动整理。 */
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
    /**
     * 接着带上“想改哪里”里说过的要求，是那一次整理的任务编号。null 是只按描述画：试着改过一次、不喜欢的，
     * 不会自己跟到下一次。
     */
    carry: z.uuid().nullable(),
    /** 主人自己选的底图，只有三视图才有。null 是自动选。 */
    sheet: sheetSchema.nullable(),
    /** 主人去掉的参考图。没有去掉的都带上。 */
    without: z.array(z.uuid()).max(8).default([]),
    count: countSchema,
    scenario: scenarioSchema,
  })
  .refine(
    ({ manual, revise, carry }) => [manual, revise, carry].filter(Boolean).length <= 1,
    '改过的英文、想改哪里和上次的要求只能有一样',
  );
export type ImageSubmission = z.input<typeof imageSubmissionSchema>;

/** 这一次要不要先请语言模型整理英文。模拟的图不看提示词，所以不为它花钱整理。 */
export const needsWriting = ({
  simulated,
  manual,
  revising,
  current,
}: {
  simulated: boolean;
  /** 用的是主人自己改过的英文。 */
  manual: boolean;
  revising: boolean;
  /** 有整理好的英文，描述也没有再改过。 */
  current: boolean;
}): boolean => !simulated && (revising || (!manual && !current));

/** 主人自己写的英文里，排得太靠后、可能不起作用的几样。 */
export const promptReachSchema = manualPromptSchema.pick({
  layout: true,
  description: true,
  avoid: true,
});
export type PromptReach = Record<'description' | 'avoid', string[]>;

/** 给一张候选里的一样东西换颜色，得到新的候选，原来那张还在。三视图的三格一起变。 */
export const recolorSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
  /** 改哪一张，是它的任务编号。 */
  jobId: z.uuid(),
  /** 给什么换颜色，例如 hair。 */
  thing: recolorSchema('给什么换颜色'),
  /** 换成什么颜色，例如 dark navy blue。 */
  color: recolorSchema('换成什么颜色'),
  count: countSchema,
  scenario: scenarioSchema,
});
export type RecolorSubmission = z.input<typeof recolorSubmissionSchema>;

/** 只把中文的描述整理成英文，先看看，不出图。 */
export const imagePromptSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
});
export type ImagePromptSubmission = z.input<typeof imagePromptSubmissionSchema>;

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
  /** 用的是主人自己改过的英文。 */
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

/** 自动整理好的英文。 */
export interface AutoPrompt {
  description: string;
  avoid: string;
  /** 整理时选的底图。地点为 null。 */
  sheet: SheetChoice | null;
  /** 描述里没有写哪里人，按东亚人写的。 */
  assumedOrigin: boolean;
  /** 不太要紧、排得太靠后的几样，用中文写，可能画不出来。 */
  faint: string[];
}

/** 一个造型或地点的出图：用哪个模型，提示词，报价，候选和任务。 */
export interface ImageGeneration {
  model: {
    label: string;
    simulated: boolean;
    /** 用哪家的哪个区域。模拟的为 null。 */
    where: string | null;
    priceNote: string;
    /** 提示词用哪种语言写。zh 直接用主人写的中文，en 要先整理成英文。 */
    language: 'en' | 'zh';
    /** 第一次用之前要说明的：内容会发到哪里、保留多久。没有要说的为 null。 */
    uploadNote: string | null;
    /** 快停用时的提醒。urgent：已经很近了，要写得显眼。 */
    notice: { text: string; urgent: boolean } | null;
  };
  /** 把中文整理成英文的文字模型。还没有选时为 null，由人自己写英文。 */
  writer: {
    label: string;
    /** 整理一次大约多少分。没有填单价时为 null。 */
    cents: number | null;
    /** 不能整理的原因，例如还没有写描述。 */
    problem: string | null;
    fingerprint: string;
  } | null;
  /** 描述里现在就能看出来的问题，例如要求像某个真人。有问题时不能出图。 */
  sourceProblem: string | null;
  draft: {
    /** 最近一次只按描述整理好的英文。还没有整理过时为 null。current：之后描述和画风都没有再改过，不用再整理。 */
    auto: (AutoPrompt & { current: boolean }) | null;
    /** 最近一次照着主人的要求改出来的英文，和那几句要求。描述后来改过就不再提。 */
    requested: (AutoPrompt & { jobId: string; notes: string[] }) | null;
    /** 最近一次出图用的是主人自己改过的英文，就接着用它。outdated：之后描述又改过，它没有跟着变。 */
    manual: (ManualPrompt & { outdated: boolean }) | null;
    /** 现在自动选的底图。 */
    sheet: SheetChoice;
    /** 主人自己选过的底图。没有选过，或者改回自动的，为 null。 */
    picked: SheetChoice | null;
    /** 固定的不要出现的。 */
    avoid: string;
  };
  targets: ImageTargetQuote[];
  /** 换颜色每张多少分。模型做不了时为 null。 */
  recolor: { cents: number; problem: string | null; fingerprint: string } | null;
  /** 新的在前。 */
  candidates: ImageCandidate[];
  /** 出图和整理提示词的全部任务，新的在前。 */
  jobs: Job[];
  budget: Budget;
  workerRunning: boolean;
}
