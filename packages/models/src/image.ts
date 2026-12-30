import {
  type AspectRatio,
  hasSheet,
  type ImagePurpose,
  type Protocol,
  type ReferenceKind,
  type Scenario,
  SHEET_CELLS,
  SHEET_LABELS,
  SHEET_SIZE,
  type SheetChoice,
  type StyleType,
} from '@green-fruit/shared';
import type { ImagePromptBasis } from './image-prompt.ts';
import { minimaxImage } from './minimax/image-model.ts';
import type { VendorIdentity } from './video.ts';

/**
 * 出图的几种做法。每家能做的不一样，由 ImageModel 写明各用哪个接口：
 * - sheet：照着底图的结构，一次画出正面、侧面和脸部特写，所以三张一定是同一个人。
 * - place：照着一张图的画风画地点。
 * - recolor：给出好的图里的一样东西换颜色，其余不变。三视图的三格一起变。
 * - edit：照着一句话改出好的图，其余不变。
 */
export type ImageOperation = 'sheet' | 'place' | 'recolor' | 'edit';

/** 供应商那边的一个接口。 */
export interface ImageEndpoint {
  /** 供应商的模型编号。 */
  model: string;
  label: string;
  cents: number;
}

/** 主人能选的一个图片模型。选一次，几种做法都用它。 */
export interface ImageModel {
  /** 存在设置里的编号。 */
  id: string;
  label: string;
  /** 模拟的不联网，不花钱。 */
  simulated: boolean;
  /** 用哪种供应商的接口。模拟的为 null。 */
  protocol: Protocol | null;
  /** 每多带一张参考图，多多少分。不能多带的为 null。 */
  referenceCents: number | null;
  /** 在哪里运行，给人看的。 */
  region: string;
  priceNote: string;
  /** 在那里核对有没有扣过费。模拟的没有。 */
  consoleUrl: string | null;
  /** 第一次用之前要说明的：内容会发到哪里、保留多久。没有要说的为 null。 */
  uploadNote: string | null;
  /** 不能做的为 null。angle 是照着自己的全景画其他角度，做法和 place 一样，价格不同。 */
  operations: Record<ImageOperation | 'angle', ImageEndpoint | null>;
}

/** 还没有选图片模型时用它：接口和价格照真的，画面由程序画。 */
export const SIMULATED_IMAGE_MODEL: ImageModel = {
  ...minimaxImage('cn'),
  id: 'simulated',
  label: '模拟出图',
  simulated: true,
  protocol: null,
  // 模拟的图不看参考图，不带。
  referenceCents: null,
  consoleUrl: null,
  uploadNote: null,
};

/** 能选的真实图片模型。接新的一家时加在这里，并实现 ImageVendor。 */
export const IMAGE_MODELS: readonly ImageModel[] = [minimaxImage('cn')];
/** 有几个站点的，各站点的写法不一样，都在这里。 */
const EVERY_IMAGE_MODEL = [...IMAGE_MODELS, minimaxImage('intl')];
/**
 * 以前用 Bedrock 上的 Stability 出过图。已经不能选，做过的任务还要写明去哪里核对。名字前后有过两种写法，例如
 * “Stability Style Guide”和“Stability 图片服务（Style Guide）”，存进任务的都在 test/support/old-bedrock.ts 里。
 */
const isOldStability = (label: string) => label.startsWith('Stability ');
const AWS_BILLING = 'https://console.aws.amazon.com/billing/home';
/** 图片任务记的是具体的接口叫什么，由它找到去哪里核对扣费。 */
export const imageConsoleOf = (label: string): string | null =>
  isOldStability(label)
    ? AWS_BILLING
    : (EVERY_IMAGE_MODEL.find(({ operations }) =>
        Object.values(operations).some((endpoint) => endpoint?.label === label),
      )?.consoleUrl ?? null);
/** region 是供应商选的站点，只有 MiniMax 有。 */
export const findImageModel = (id: string, region: string | null = null) =>
  id === minimaxImage('cn').id
    ? minimaxImage(region === 'intl' ? 'intl' : 'cn')
    : IMAGE_MODELS.find((model) => model.id === id);

// ---- 画法 ----

/** 照着哪张图画：程序自带的，或者作品里的一张图。 */
export type ImageBase = { asset: string } | { mediaId: string };

/** 还没有别的地点可以参照时，用程序自带的画风图。 */
export const styleAsset = (style: StyleType): string => `styles/${style}.jpg`;
export const sheetAsset = ({ figure, outfit, hair }: SheetChoice): string =>
  `sheets/${figure}-${outfit}-${hair}.png`;
export const describeSheet = ({ figure, outfit, hair }: SheetChoice) =>
  `底图：${SHEET_LABELS.figure[figure]}，${SHEET_LABELS.outfit[outfit]}，${SHEET_LABELS.hair[hair]}`;

const DIGITS = '零一二三四五六七八九';
/** 几岁：“18”“１８”“十八”“二十几”“三四”。连着写几个数的取第一个，“几”算 5。 */
function readAge(text: string): number {
  const plain = text.normalize('NFKC');
  if (/^\d+$/.test(plain)) return Number(plain);
  if (plain.includes('百')) return 100;
  const digit = (part: string) => {
    const first = part.replace('两', '二')[0];
    return first === undefined ? null : first === '几' ? 5 : DIGITS.indexOf(first);
  };
  const [tens = '', ones] = plain.split('十');
  return ones === undefined ? (digit(tens) ?? 0) : (digit(tens) ?? 1) * 10 + (digit(ones) ?? 0);
}
/** 写了年龄的按年龄算。写了几个的，例如“三岁丧母，今年十八岁”，取最大的。没有写时为 null。 */
function findAge(text: string): number | null {
  const ages = [
    ...text.matchAll(
      /([\d０-９]{1,3}|[零一二两三四五六七八九十百几]{1,5})[多来]?\s*(?:岁(?![数月])|出头)/g,
    ),
  ].map(([, age = '']) => readAge(age));
  return ages.length > 0 ? Math.max(...ages) : null;
}
/** 不到这个岁数的用孩子的底图，再大的身高和成人差不多。 */
const GROWN_AGE = 13;
/** “长”“短”和“发”之间可以隔着的字，例如“长直发”“短的卷发”。别的不算，“长裙，黑发”不是长发。 */
const BETWEEN = '[直卷黑棕金银白红蓝绿紫粉灰褐栗茶青深浅亮碎微大波浪色的]{0,5}';
const SHORT_HAIR = new RegExp(`短${BETWEEN}发|头?发[很较偏]?短|寸头|光头|平头|齐耳|板寸`);
const LONG_HAIR = new RegExp(
  `长${BETWEEN}发|头?发[很较偏]?长|黑长直|马尾|辫|发髻|[及过齐披]肩|[及齐过]腰`,
);

/** 按中文的描述先选一张底图。只是起点，主人能换。 */
export function guessSheet(text: string): SheetChoice {
  const age = findAge(text);
  const isChild = age === null ? /孩子|儿童|小孩|男孩|女孩|小朋友|幼/.test(text) : age < GROWN_AGE;
  const figure = isChild
    ? 'child'
    : /男(?!友|朋友)|他(?!人|们)|先生|大叔|爷爷|父亲|爸爸/.test(text) && !/女/.test(text)
      ? 'man'
      : 'woman';
  const outfit =
    /裙|旗袍/.test(text) && figure !== 'man'
      ? 'skirt'
      : /大衣|风衣|长外套|长袍|长衫|斗篷|披风|白大褂|雨衣|袍/.test(text)
        ? 'coat'
        : 'top';
  const hair = SHORT_HAIR.test(text)
    ? 'short'
    : LONG_HAIR.test(text) || figure === 'woman'
      ? 'long'
      : 'short';
  const choice = { figure, outfit, hair } as const;
  return hasSheet(choice) ? choice : { ...choice, outfit: 'coat' };
}

// ---- 检查 ----

/** 只画虚构的人（ADR 0005）。这里只认写得很明白的说法；写着某个名字、但看不出是不是真人的，靠出图旁边的提醒。 */
const FAMOUS = '(?:明星|演员|影星|影后|影帝|歌手|艺人|爱豆|网红|名人|主持人|球星)';
const REAL_PERSON_ZH = new RegExp(
  // 说长相的，后面怎么写都算。
  `(?:长得像|酷似|神似|撞脸|原型是|扮演者)[^，。、；,;\\n]{0,12}(?:${FAMOUS}|真人|本人)` +
    // 只是打比方的不算，例如“像演员一样的站姿”。
    `|(?:[参照模][考着仿照]|(?<![画头雕塑影录图偶])像|(?<![类相近])似(?!乎))[^，。、；,;\\n]{0,12}` +
    `(?:${FAMOUS}(?!海报)|真人的?(?:照片|长相|样子|脸)|本人)(?!一样|似的|那样|一般)`,
);
const REAL_PERSON_EN =
  /\b(?:look(?:s|ing)?\s+(?:\w+\s+)?like|resembl\w+|likeness of|lookalike|in the style of)\b[^.\n]{0,40}\b(?:celebrity|actor|actress|movie star|film star|pop star|singer|idol|influencer|politician|model)\b|\bcelebrity\b/i;

/** 照着写的几段中文，各在哪一栏。提示里写明，主人才知道去哪里改。 */
export const sourceFields = (
  kind: ReferenceKind,
  { appearance, description, style }: ImagePromptBasis,
): { where: string; text: string }[] => [
  ...(appearance === null ? [] : [{ where: '角色的“关键外貌”', text: appearance }]),
  { where: kind === 'look' ? '造型的“外观描述”' : '地点的“描述”', text: description },
  { where: '作品设置里的“画风描述”', text: style.description },
];

/** 中文的描述里有没有要求像真人。没有问题时返回 null。 */
export function sourceProblem(kind: ReferenceKind, basis: ImagePromptBasis): string | null {
  for (const { where, text } of sourceFields(kind, basis)) {
    const found = REAL_PERSON_ZH.exec(text)?.[0];
    if (found) {
      return `${where}里写着“${found}”。只能画虚构的人物，请改掉这一处，直接写长什么样`;
    }
  }
  return null;
}

/** 主人自己改过的提示词，只查有没有要求像真人。 */
export const promptProblems = (texts: readonly string[]): string[] =>
  [REAL_PERSON_ZH, REAL_PERSON_EN].flatMap((pattern) => {
    const found = pattern.exec(texts.join('\n'))?.[0];
    return found ? [`只能画虚构的人物，请去掉“${found}”`] : [];
  });

// ---- 任务 ----

/** 出图任务提交时保存的全部内容，执行时只读它。 */
export interface ImageInput {
  /** 画的是什么，例如“阿栀 · 校服 · 三视图”。 */
  title: string;
  operation: ImageOperation;
  /** 用的是哪几段，主人自己改过的以后接着用。在另一张上改的沿用那一张的。 */
  written: WrittenParts;
  /** 主人这一次说的要改哪里。 */
  note: string | null;
  /** 另外带着的参考图，跟在 base 后面，编号从 2 开始。以前的任务没有这一项。 */
  references?: ImageReference[];
  /** 要画多大，例如 2720x1536。以前用 Bedrock 画的没有。 */
  size?: string | null;
  /** 实际发出去的。 */
  prompt: string;
  /** 以前用 Bedrock 画的，不要出现的单独发。现在写在提示词里，所以是空的。 */
  avoid: string;
  /** 只有模拟的用得上。 */
  seed: number;
  /** 照着画的图。换颜色时就是要改的那张。 */
  base: ImageBase;
  /** 给人看的说明，例如“照着“旧站台”的画风”。 */
  basis: string;
  /** 地点才有。三视图和底图一样大，换颜色和原图一样大。 */
  aspectRatio: AspectRatio | null;
  scenario: Scenario;
}

/** 一张参考图是作品里的哪一张，给人看的说明。 */
export interface ImageReference {
  mediaId: string;
  label: string;
}

export interface WrittenParts {
  description: string;
  layout: string;
  /** 画风、背景和质感，放在最后。 */
  finish: string;
  avoid: string;
  sheet: SheetChoice | null;
  /** 底图是主人自己选的，不是自动选的。 */
  picked: boolean;
  /** 主人自己改过的，不是照描述拼的。 */
  manual: boolean;
  /** 当时的描述，以后改过才看得出来。 */
  source: ImagePromptBasis;
}

/** 照着哪张底图。 */
export const sheetBase = (sheet: SheetChoice): { base: ImageBase; basis: string } => ({
  base: { asset: sheetAsset(sheet) },
  basis: describeSheet(sheet),
});

/** 种子的范围，各接口都接受。0 表示随机，所以不用。 */
export const SEED_MAX = 4_294_967_294;

export interface ImageRequest
  extends Pick<ImageInput, 'operation' | 'prompt' | 'seed' | 'aspectRatio' | 'scenario' | 'size'> {
  jobId: string;
  /** 第一张是照着画的那张，后面是另外的参考图。 */
  images: readonly Uint8Array[];
}

/**
 * 出图是一次请求，没有任务编号。错误的分法和 VideoVendor.submit 一样，另外：
 * - NoImageError：供应商处理了，但没有给图，例如内容审核不通过。官方没有写收不收费。
 */
export interface ImageVendor extends VendorIdentity {
  generate(request: ImageRequest): Promise<{
    image: Uint8Array;
    /** 按实际用量算的钱。按张收费的不填，就是报的价。 */
    cents?: number | null;
    /** 供应商改写之后、实际用的提示词。 */
    revisedPrompt?: string | null;
  }>;
}
export class NoImageError extends Error {}

/** 照着画的图，长宽比最多多少。再窄长的画出来会变形。 */
export const BASE_IMAGE_MAX_RATIO = 2.5;
/**
 * 按用量收费，照着画的图和参考图送 1K 的：官方参考价按 1K 写，越大越贵，看得清长相和版式就够。在一张
 * 上改时送原来的大小，不然改完会变糊。报价按这两种大小算，改了要一起改。
 */
export const REFERENCE_FIT = { maxSide: 2048, maxPixels: 1024 * 1024, maxBytes: 8 * 1024 * 1024 };
export const EDIT_FIT = { maxSide: 4096, maxPixels: 2048 * 2048, maxBytes: 15 * 1024 * 1024 };
/** 官方不收更窄长的。 */
export const REFERENCE_MAX_RATIO = 4;

/**
 * 一张三视图按格子怎么裁。出图时分隔线会左右挪动一点（试过的偏了 20 像素），所以靠近线的一边往里收；
 * 上下也收掉一点空白，不然正面和侧面太窄长，有的视频模型不收。
 */
export function sheetCells(
  width: number,
  height: number,
): { purpose: ImagePurpose; left: number; top: number; width: number; height: number }[] {
  const scale = width / SHEET_SIZE.width;
  const last = SHEET_CELLS.length - 1;
  return SHEET_CELLS.map((cell, index) => {
    const from = cell.left + (index === 0 ? 0 : DIVIDER_MARGIN);
    const to = cell.left + cell.width - (index === last ? 0 : DIVIDER_MARGIN);
    // 脸部特写够宽，只收左边。
    const [above, below] = index === last ? [0, 0] : [56, 36];
    return {
      purpose: cell.purpose,
      left: Math.round(from * scale),
      top: Math.round(above * scale),
      width: Math.floor((to - from) * scale),
      height: Math.min(height, Math.floor((SHEET_SIZE.height - above - below) * scale)),
    };
  });
}
const DIVIDER_MARGIN = 26;
