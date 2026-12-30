import {
  type AspectRatio,
  describeUsd,
  hasSheet,
  type ImagePurpose,
  type ImageTarget,
  type Protocol,
  type ReferenceKind,
  type Scenario,
  SHEET_CELLS,
  SHEET_LABELS,
  SHEET_SIZE,
  type SheetChoice,
  type StyleType,
  usdCentsToCents,
} from '@green-fruit/shared';
import { beyondLimit } from './clip-tokens.ts';
import type { ImagePromptBasis, WrittenImagePrompt } from './image-prompt.ts';
import { minimaxImage } from './minimax/image-model.ts';
import { findNames } from './names.ts';
import type { NameEntry } from './snapshot.ts';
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
  /**
   * 提示词用哪种语言写。en 只看得清一小段英文，要先请语言模型整理（recipeOf）；zh 直接用主人写的中文拼
   * （image-direct.ts），也能同时看几张参考图。
   */
  language: 'en' | 'zh';
  /** 每多带一张参考图，多多少分。不能多带的为 null。 */
  referenceCents: number | null;
  /** 在哪里运行，给人看的。 */
  region: string;
  priceNote: string;
  /** 供应商停用它的日期。没有公布时为 null。 */
  retiresOn: string | null;
  /** 在那里核对有没有扣过费。模拟的没有。 */
  consoleUrl: string | null;
  /** 第一次用之前要说明的：内容会发到哪里、保留多久。没有要说的为 null。 */
  uploadNote: string | null;
  /** 不能做的为 null。 */
  operations: Record<ImageOperation, ImageEndpoint | null>;
}

const STABILITY_USD_CENTS = 7;
const stability = (name: string, label: string): ImageEndpoint => ({
  model: `us.stability.stable-image-${name}-v1:0`,
  label: `Stability 图片服务（${label}）`,
  cents: usdCentsToCents(STABILITY_USD_CENTS),
});

/**
 * Bedrock 上的 Stability 图片服务。依据和真接口试出来的结果见 docs/research/bedrock-image.md。
 *
 * 从文字直接出图的三个（Ultra、SD3.5 Large、Core）不在这里：它们已经不让没有在用的账号调用。
 */
export const STABILITY_ON_BEDROCK: ImageModel = {
  id: 'bedrock:stability',
  label: 'Stability 图片服务',
  simulated: false,
  protocol: 'bedrock',
  language: 'en',
  referenceCents: null,
  // 只在三个美国区域有。固定用试过的这个，不跟着供应商填的区域走。
  region: 'us-west-2',
  priceNote: describeUsd(STABILITY_USD_CENTS, '张'),
  retiresOn: '2027-05-09',
  consoleUrl: 'https://console.aws.amazon.com/billing/home',
  uploadNote: null,
  operations: {
    sheet: stability('control-structure', 'Control Structure'),
    place: stability('style-guide', 'Style Guide'),
    recolor: stability('search-recolor', 'Search and Recolor'),
    edit: null,
  },
};

/** 还没有选图片模型时用它：接口和价格照真的，画面由程序画。 */
export const SIMULATED_IMAGE_MODEL: ImageModel = {
  ...STABILITY_ON_BEDROCK,
  id: 'simulated',
  label: '模拟出图',
  simulated: true,
  protocol: null,
  retiresOn: null,
  consoleUrl: null,
};

/** 能选的真实图片模型。接新的一家时加在这里，并实现 ImageVendor。 */
export const IMAGE_MODELS: readonly ImageModel[] = [minimaxImage('cn'), STABILITY_ON_BEDROCK];
/** 有几个站点的，各站点的写法不一样，都在这里。 */
const EVERY_IMAGE_MODEL = [...IMAGE_MODELS, minimaxImage('intl')];
/** 图片任务记的是具体的接口叫什么，由它找到去哪里核对扣费。 */
export const imageConsoleOf = (label: string): string | null =>
  EVERY_IMAGE_MODEL.find(({ operations }) =>
    Object.values(operations).some((endpoint) => endpoint?.label === label),
  )?.consoleUrl ?? null;
/** region 是供应商选的站点，只有 MiniMax 有。 */
export const findImageModel = (id: string, region: string | null = null) =>
  id === minimaxImage('cn').id
    ? minimaxImage(region === 'intl' ? 'intl' : 'cn')
    : IMAGE_MODELS.find((model) => model.id === id);

const DAY_MS = 24 * 60 * 60_000;
/** 离停用还有这么久时就提醒，来得及换别家。 */
const NOTICE_DAYS = 180;
/** 离停用不到这么久时，要写得显眼。 */
const URGENT_DAYS = 60;
/** 停用日期当天开始就不能用了。 */
export const isRetired = ({ retiresOn }: Pick<ImageModel, 'retiresOn'>, now: Date) =>
  retiresOn !== null && now.getTime() >= Date.parse(retiresOn);
export function describeRetirement(
  { retiresOn, label }: Pick<ImageModel, 'retiresOn' | 'label'>,
  now: Date,
): string | null {
  if (retiresOn === null || Date.parse(retiresOn) - now.getTime() > NOTICE_DAYS * DAY_MS) {
    return null;
  }
  return isRetired({ retiresOn }, now)
    ? `${label} 已经在 ${retiresOn} 停用，请换一个图片模型`
    : `${label} 会在 ${retiresOn} 停用，在那之前要换别家。超过半个月没有用过，也可能提前用不了`;
}
/** 还早的时候只写一行小字。 */
export const briefRetirement = ({ retiresOn }: Pick<ImageModel, 'retiresOn'>) =>
  `这个图片模型 ${retiresOn} 停用，之前要换一家`;
/** 离停用已经很近，或者已经停用。 */
export const isRetirementUrgent = ({ retiresOn }: Pick<ImageModel, 'retiresOn'>, now: Date) =>
  retiresOn !== null && Date.parse(retiresOn) - now.getTime() < URGENT_DAYS * DAY_MS;

// ---- 画法 ----

/** 照着哪张图画：程序自带的，或者作品里的一张图。 */
export type ImageBase = { asset: string } | { mediaId: string };

type Figure = SheetChoice['figure'];
/**
 * 图片模型只看得清提示词的前 75 个词元（clip-tokens.ts），所以排在最前面的只留画什么、什么画风，紧接着就是
 * 要画的内容；背景和质感放在最后，被截掉也不要紧。不要出现的也一样，最怕多画出来的放在前面。
 */
interface Recipe {
  sheet: { layout(figure: Figure): string; finish: string; avoidFirst: string };
  /** 有多听底图的。太小会多画一个人，或者画成背面。 */
  sheetStrength: number;
  place: { layout: string; finish: string };
  avoid: string;
  /** 只有画地点时才用。 */
  stylePreset: string | null;
}
/** 三格各是什么也要写在前面：放到最后时，图片模型看不到，真的多画过一个人。 */
const VIEWS = 'front view, side view, face close-up';
const VIEWS_FINISH = 'full body, same outfit in every view, plain light grey background';
/** 每种画风的参数，由真接口试出来，见 docs/research/bedrock-image.md。 */
const RECIPES: Record<StyleType, Recipe> = {
  anime: {
    sheet: {
      layout: () =>
        `character turnaround sheet of the same character, ${VIEWS}, 2D anime illustration, cel shading`,
      finish: `${VIEWS_FINISH}, clean line art`,
      avoidFirst: 'extra people, back view',
    },
    sheetStrength: 0.6,
    place: {
      layout: 'empty deserted scene, wide establishing shot, 2D anime background illustration',
      finish: 'everything in sharp focus, clean line art, cel shading',
    },
    avoid: '3d render, photo',
    stylePreset: null,
  },
  realistic: {
    sheet: {
      // 写成“同一个人的三张照片”，才像真人照片，不像三维角色。
      layout: (figure) =>
        `three separate photos of the same ${figure} side by side, ${VIEWS}, studio photo, real person`,
      finish: `${VIEWS_FINISH}, photorealistic, natural skin texture, soft light, realistic human proportions, real person skin pores, fictional person`,
      avoidFirst: 'extra people, back view, cgi, 3d character, doll',
    },
    sheetStrength: 0.5,
    place: {
      layout: 'empty deserted scene, wide establishing shot, detailed photograph, 35mm',
      finish: 'everything in sharp focus',
    },
    avoid: 'cartoon, anime, illustration, drawing, big eyes',
    stylePreset: 'photographic',
  },
};
/** 有多像参考图的画风。大了会把参考图的虚焦和明暗也带进来。 */
const PLACE_FIDELITY = 0.1;
const SHEET_AVOID = 'different clothes, busy background, text, letters, watermark, logo';
/** 只在这里提到人：写进要画的内容里，哪怕写的是“没有人”，也可能多画出人来。 */
const PLACE_AVOID_FIRST = 'people, person, human figure';
const PLACE_AVOID = 'text, letters, watermark, logo, blurry, out of focus, bokeh';

/** 一种要画的图默认的版式和画法、不要出现的，以及有多听那张图的。 */
export function recipeOf(target: ImageTarget, style: StyleType) {
  const recipe = RECIPES[style];
  const isSheet = target === 'sheet';
  const { layout, finish } = recipe.place;
  const place = target === 'other' ? `${layout}, seen from another angle` : layout;
  const layoutFor = (figure: Figure) => (isSheet ? recipe.sheet.layout(figure) : place);
  return {
    operation: isSheet ? ('sheet' as const) : ('place' as const),
    /** 排在最前面的。 */
    layouts: { woman: layoutFor('woman'), man: layoutFor('man'), child: layoutFor('child') },
    /** 排在最后面的。 */
    finish: isSheet ? recipe.sheet.finish : finish,
    avoid: {
      first: isSheet ? recipe.sheet.avoidFirst : PLACE_AVOID_FIRST,
      last: `${isSheet ? SHEET_AVOID : PLACE_AVOID}, ${recipe.avoid}`,
    },
    strength: isSheet ? recipe.sheetStrength : PLACE_FIDELITY,
    stylePreset: isSheet ? null : recipe.stylePreset,
  };
}
export type FixedAvoid = ReturnType<typeof recipeOf>['avoid'];

/** 还没有别的地点可以参照时，用程序自带的画风图。 */
export const styleAsset = (style: StyleType): string => `styles/${style}.jpg`;
export const sheetAsset = ({ figure, outfit, hair }: SheetChoice): string =>
  `sheets/${figure}-${outfit}-${hair}.png`;
export const describeSheet = ({ figure, outfit, hair }: SheetChoice) =>
  `底图：${SHEET_LABELS.figure[figure]}，${SHEET_LABELS.outfit[outfit]}，${SHEET_LABELS.hair[hair]}`;

/** 按中文的描述先选一张底图。只是起点，主人能换，文字模型整理时也会选。 */
export function guessSheet(text: string): SheetChoice {
  const figure = /孩子|儿童|小孩|男孩|女孩|小朋友|幼|[3-9１-９]\s*岁(?!数)/.test(
    text.replace(/\d{2,}\s*岁/g, ''),
  )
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
  const hair = /短发|寸头|光头|平头|齐耳|板寸/.test(text)
    ? 'short'
    : /长发|马尾|辫|披肩|及腰|发髻/.test(text) || figure === 'woman'
      ? 'long'
      : 'short';
  const choice = { figure, outfit, hair } as const;
  return hasSheet(choice) ? choice : { ...choice, outfit: 'coat' };
}

/** 发出去的完整提示词：先是画什么和画风，再是要画的内容，最后是背景和质感。 */
export const joinPrompt = (...parts: string[]) =>
  parts
    .map((part) => part.trim().replace(/[.,\s]+$/, ''))
    .filter(Boolean)
    .join('. ');

export const phrasesOf = (text: string) =>
  text
    .split(',')
    .map((one) => one.trim())
    .filter(Boolean);
/** 固定的不要出现的，中间加上模型另外写的，去掉重复。 */
export const mergeAvoid = ({ first, last }: FixedAvoid, more: string) =>
  [...new Set([first, more, last].flatMap(phrasesOf))].join(', ');
/** 去掉固定的那几样，只留另外写的。固定的由程序加，不用模型操心。 */
export function withoutFixedAvoid({ first, last }: FixedAvoid, avoid: string): string {
  const known = new Set([first, last].flatMap(phrasesOf));
  return phrasesOf(avoid)
    .filter((one) => !known.has(one))
    .join(', ');
}
export const NO_FIXED_AVOID: FixedAvoid = { first: '', last: '' };

/** 主人自己写的英文里，排在前 75 个词元之后、可能不起作用的几样。只提醒，不拦。 */
export function beyondReach({
  layout,
  description,
  avoid,
}: {
  layout: string;
  description: string;
  avoid: string;
}): { description: string[]; avoid: string[] } {
  const pick = (before: string, text: string) => {
    const phrases = phrasesOf(text);
    return beyondLimit(before, phrases).map((index) => phrases[index] as string);
  };
  return {
    description: pick(layout.trim() ? `${layout.trim()}.` : '', description),
    avoid: pick('', avoid),
  };
}

// ---- 检查 ----

const HAN = /\p{Script=Han}+/gu;
/**
 * 只画虚构的人（ADR 0005）。这里只认写得很明白的说法；写着某个名字、但看不出是不是真人的，由整理提示词的
 * 文字模型认，见 image-prompt.ts。
 */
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

/** 整理时依据的几段中文，各在哪一栏。提示里写明，主人才知道去哪里改。 */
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

/** 要发出去的英文有没有问题，能发时返回空数组。 */
export function promptProblems(texts: readonly string[], names: readonly NameEntry[]): string[] {
  const text = texts.join('\n');
  const chinese = [...new Set(text.match(HAN) ?? [])].slice(0, 5);
  // 大小写也一样才算称呼，免得把 rose 当成叫 Rose 的角色。
  const called = [
    ...new Set(
      findNames(text, names)
        .map(({ name }) => name)
        .filter(
          (name) => names.some((entry) => entry.name === name) && !/^\p{Script=Han}/u.test(name),
        ),
    ),
  ];
  const real = REAL_PERSON_EN.exec(text)?.[0];
  return [
    ...(chinese.length > 0
      ? [`提示词要用英文，还有中文：${chinese.map((one) => `“${one}”`).join('、')}`]
      : []),
    ...(called.length > 0
      ? [`提示词里有角色的称呼：${called.map((one) => `“${one}”`).join('、')}，请去掉`]
      : []),
    ...(real ? [`只能画虚构的人物，请去掉“${real}”`] : []),
  ];
}

/** 看得懂中文的模型，主人自己改过的只查有没有要求像真人。 */
export const directProblems = (texts: readonly string[]): string[] =>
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
  /** 用的是哪几段英文，以后照着它再改。换颜色的沿用原来那张的。 */
  written: WrittenParts;
  /** 主人这一次说的要改哪里。 */
  note: string | null;
  /** 换过的颜色，例如“dark navy blue hair”。英文里还没有写，照着它再改时要告诉模型。 */
  recolored: string[];
  /** 另外带着的参考图，跟在 base 后面，编号从 2 开始。以前的任务没有这一项。 */
  references?: ImageReference[];
  /** 要画多大，例如 2720x1536。由做法决定的为 null 或者没有。 */
  size?: string | null;
  /** 实际发出去的。 */
  prompt: string;
  avoid: string;
  seed: number;
  /** 照着画的图。换颜色时就是要改的那张。 */
  base: ImageBase;
  /** 给人看的说明，例如“照着“旧站台”的画风”。 */
  basis: string;
  strength: number | null;
  stylePreset: string | null;
  /** 地点才有。三视图和底图一样大，换颜色和原图一样大。 */
  aspectRatio: AspectRatio | null;
  /** 给什么换颜色。别的做法为 null。 */
  search: string | null;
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
  /** 背景和质感，放在最后。 */
  finish: string;
  avoid: string;
  /** 带着主人以前说过的哪几句要求。 */
  notes: string[];
  sheet: SheetChoice | null;
  /** 底图是主人自己选的，不是自动选的。 */
  picked: boolean;
  /** 主人自己改过的英文，不是自动整理的。 */
  manual: boolean;
  /** 英文是按哪一份中文写的，以后描述改过才看得出来。 */
  source: ImagePromptBasis;
}

/** 要等提示词整理好的出图任务，提交时先存这些。其余的由 completeImage 补上。 */
export interface WaitingImageInput
  extends Omit<ImageInput, 'written' | 'prompt' | 'avoid' | 'base' | 'basis'> {
  waiting: {
    layouts: Record<Figure, string>;
    /** 照着主人改过的英文再改时，沿用那一份的。 */
    layout: string | null;
    finish: string;
    notes: string[];
    /** 固定的不要出现的。照着主人改过的英文再改时为空，因为模型看到的就是全部。 */
    avoid: FixedAvoid;
    /** 主人自己选的底图。没有选的，用整理时选的。 */
    sheet: SheetChoice | null;
    /** 地点照着哪张图。三视图照着底图，为 null。 */
    based: { base: ImageBase; basis: string } | null;
    manual: boolean;
    source: ImagePromptBasis;
  };
}

/** 提示词整理好了，补上实际要发出去的全部内容。 */
export function completeImage(
  { waiting, ...input }: WaitingImageInput,
  written: WrittenImagePrompt,
): ImageInput {
  const { manual, source, based, finish, notes } = waiting;
  const sheet = based ? null : (waiting.sheet ?? written.sheet);
  if (!based && !sheet) throw new Error('没有底图');
  const layout = waiting.layout ?? waiting.layouts[sheet?.figure ?? 'woman'];
  const { description } = written;
  const avoid = mergeAvoid(waiting.avoid, written.avoid);
  return {
    ...input,
    written: {
      ...{ description, layout, finish, avoid, notes, sheet, manual, source },
      picked: waiting.sheet !== null,
    },
    prompt: joinPrompt(layout, description, finish),
    avoid,
    ...(based ?? sheetBase(sheet as SheetChoice)),
  };
}

/** 照着哪张底图。 */
export const sheetBase = (sheet: SheetChoice): { base: ImageBase; basis: string } => ({
  base: { asset: sheetAsset(sheet) },
  basis: describeSheet(sheet),
});

/** 种子的范围，各接口都接受。0 表示随机，所以不用。 */
export const SEED_MAX = 4_294_967_294;

export interface ImageRequest
  extends Pick<
    ImageInput,
    | 'operation'
    | 'prompt'
    | 'avoid'
    | 'seed'
    | 'strength'
    | 'stylePreset'
    | 'aspectRatio'
    | 'search'
    | 'scenario'
    | 'size'
  > {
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

/** 供应商对送去的图的要求：总像素、长宽比，见 docs/research/bedrock-image.md。 */
export const BASE_IMAGE_FIT = { maxSide: 8000, maxPixels: 9_437_184, maxBytes: 15 * 1024 * 1024 };
export const BASE_IMAGE_MAX_RATIO = 2.5;
/**
 * 按用量收费的（MiniMax），照着画的图和参考图送 1K 的：官方参考价按 1K 写，越大越贵，看得清长相和版式就够。在一张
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
