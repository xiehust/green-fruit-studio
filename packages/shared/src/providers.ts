import { z } from 'zod';
import type { MusicModelOption } from './music.ts';
import { INTEGER_MAX, saveIdSchema, textSchema, versionSchema } from './text.ts';
import type { VideoDefault, VideoModelOption } from './video-models.ts';
import type { Work } from './works.ts';

/** 文字模型的接口。 */
export const TEXT_PROTOCOLS = ['openai', 'anthropic', 'bedrock'] as const;
export type TextProtocol = (typeof TEXT_PROTOCOLS)[number];
/** 视频模型的接口。模型是固定的，不用另外添加。每种最多一个供应商。官方的地址也是固定的，自部署的由人填。 */
export const VIDEO_PROTOCOLS = ['sand_ai', 'self_hosted_magi', 'self_hosted_h3'] as const;
export type VideoProtocol = (typeof VIDEO_PROTOCOLS)[number];
/** 供应商用哪种接口。MiniMax 现在用来配音，以后出图、出视频也用同一个供应商和密钥。 */
export const PROTOCOLS = [
  ...TEXT_PROTOCOLS,
  ...VIDEO_PROTOCOLS,
  'minimax',
  'self_hosted_h3_image',
  'self_hosted_yue2',
  'self_hosted_stable_audio',
] as const;
export type Protocol = (typeof PROTOCOLS)[number];
export const isVideoProtocol = (protocol: Protocol): protocol is VideoProtocol =>
  (VIDEO_PROTOCOLS as readonly string[]).includes(protocol);
/** 自己在有 GPU 的机器上部署的：地址由人填，密钥可以没有，不收钱，机器平时可能关着。 */
export const SELF_HOSTED_PROTOCOLS = [
  'self_hosted_magi',
  'self_hosted_h3',
  'self_hosted_h3_image',
  'self_hosted_yue2',
  'self_hosted_stable_audio',
] as const;
export type SelfHostedProtocol = (typeof SELF_HOSTED_PROTOCOLS)[number];
/** 做音乐的机器：歌和配乐各是一个服务，见 ADR 0040。 */
export const MUSIC_PROTOCOLS = ['self_hosted_yue2', 'self_hosted_stable_audio'] as const;
export type MusicProtocol = (typeof MUSIC_PROTOCOLS)[number];
export const isMusicProtocol = (protocol: Protocol): protocol is MusicProtocol =>
  (MUSIC_PROTOCOLS as readonly string[]).includes(protocol);
export const isSelfHosted = (protocol: Protocol | null): protocol is SelfHostedProtocol =>
  (SELF_HOSTED_PROTOCOLS as readonly (string | null)[]).includes(protocol);
/** 模型写在程序里，不用另外添加。这样的供应商每种最多一个，也不能改成别的接口。 */
export const hasFixedModels = (
  protocol: Protocol,
): protocol is VideoProtocol | SelfHostedProtocol | 'minimax' =>
  isVideoProtocol(protocol) || isSelfHosted(protocol) || protocol === 'minimax';
/** 接口地址是固定的，由程序填，不发给界面填。 */
export const hasFixedUrl = (protocol: Protocol) => protocol === 'sand_ai' || protocol === 'minimax';
/** 要选区域或站点的。 */
export const hasRegion = (protocol: Protocol) => protocol === 'bedrock' || protocol === 'minimax';

/** MiniMax 有两个站点：账号、密钥、价格和音色都不一样，密钥不能混用。存在供应商的 region 里。 */
export const MINIMAX_SITES = ['cn', 'intl'] as const;
export type MinimaxSite = (typeof MINIMAX_SITES)[number];
export const MINIMAX_SITE_LABELS: Record<MinimaxSite, string> = { cn: '国内站', intl: '国际站' };
/** 选站点时要知道的，见 docs/research/minimax-api.md 的“使用条款”。 */
export const MINIMAX_SITE_NOTES: Record<MinimaxSite, string> = {
  cn: '国内站（platform.minimax.cn）的协议要求在中国大陆境内使用，不含香港、澳门和台湾。请求是从装 studio 的这台电脑发出的。',
  intl: '国际站（platform.minimax.io）按美元收费，配音比国内站贵一倍多。协议要求遵守所在国家的法律。',
};
export const PROTOCOL_LABELS: Record<Protocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic Messages',
  bedrock: 'Amazon Bedrock',
  sand_ai: 'Sand.ai（MAGI-2、MAGI-2.5 视频）',
  self_hosted_magi: '自部署 MAGI-2',
  self_hosted_h3: '自部署 MiniMax H3',
  self_hosted_h3_image: '自部署 H3-Image',
  self_hosted_yue2: '自部署 YuE2（歌）',
  self_hosted_stable_audio: '自部署 Stable Audio 3（配乐）',
  minimax: 'MiniMax',
};

/** 怎样证明身份。bearer 是 Authorization: Bearer，aws 是服务器自己的 AWS 身份。 */
export const AUTH_METHODS = ['bearer', 'x_api_key', 'aws', 'none'] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];
export const AUTH_METHOD_LABELS: Record<AuthMethod, string> = {
  bearer: 'Authorization: Bearer',
  x_api_key: 'x-api-key',
  aws: '服务器的 AWS 身份',
  none: '不需要密钥',
};
/** 每种接口能用的鉴权方式，第一个是默认的。 */
export const PROTOCOL_AUTH_METHODS: Record<Protocol, readonly AuthMethod[]> = {
  openai: ['bearer', 'none'],
  anthropic: ['x_api_key', 'bearer', 'none'],
  bedrock: ['aws', 'bearer'],
  sand_ai: ['bearer'],
  self_hosted_magi: ['none', 'bearer'],
  self_hosted_h3: ['none', 'bearer'],
  self_hosted_h3_image: ['none', 'bearer'],
  self_hosted_yue2: ['none', 'bearer'],
  self_hosted_stable_audio: ['none', 'bearer'],
  minimax: ['bearer'],
};
export const needsKey = (auth: AuthMethod) => auth === 'bearer' || auth === 'x_api_key';

const MUSIC_PATHS = /(\/v1(\/(songs|plans|listen|music))?|\/health)$/;
/** 多粘贴的部分：程序会自己加上具体的接口路径。 */
const EXTRA_PATHS = {
  openai: /\/chat\/completions$/,
  anthropic: /(\/v1)?(\/messages)?$/,
  self_hosted_magi: /\/v1(\/(videos|models))?$/,
  self_hosted_h3: /\/v1(\/(videos|models))?$/,
  self_hosted_h3_image: /\/v1(\/(images(\/(edits|generations))?|models))?$/,
  // 两个的都认：贴错了另一个服务的，去掉之后一测就说得出是哪一个。
  self_hosted_yue2: MUSIC_PATHS,
  self_hosted_stable_audio: MUSIC_PATHS,
};
/** 地址由人填写的接口。 */
export type AddressedProtocol = keyof typeof EXTRA_PATHS;

/**
 * 把接口地址整理成保存时的写法。只是写法不同的地址，整理之后相同。写得不对时返回 null，
 * 由接口服务说明原因。
 */
export function normalizeBaseUrl(value: string, protocol: AddressedProtocol): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return url.origin + url.pathname.replace(/\/+$/, '').replace(EXTRA_PATHS[protocol], '');
}

/** 地址写明是本机时，不用在服务器上放行也能用。自己部署的模型常常经过隧道连。 */
export const allowsLoopback = (protocol: Protocol) => isSelfHosted(protocol);

/** 流程里需要模型的一步。每个用途有一个默认模型，按要用哪一类模型分开。 */
export const TEXT_PURPOSES = ['split_script'] as const;
export type TextPurpose = (typeof TEXT_PURPOSES)[number];
export const PICTURE_PURPOSES = ['look_image', 'location_image'] as const;
export type PicturePurpose = (typeof PICTURE_PURPOSES)[number];
export const PURPOSES = [...TEXT_PURPOSES, ...PICTURE_PURPOSES] as const;
export type Purpose = (typeof PURPOSES)[number];
export const isPicturePurpose = (purpose: Purpose): purpose is PicturePurpose =>
  (PICTURE_PURPOSES as readonly string[]).includes(purpose);
export const PURPOSE_LABELS: Record<Purpose, string> = {
  split_script: '拆剧本',
  look_image: '角色定稿图',
  location_image: '地点定稿图',
};
/** 要求模型只输出 JSON 的三种办法，从最可靠的排起。 */
export const FORMAT_LEVELS = ['json_schema', 'json_object', 'prompt'] as const;
export type FormatLevel = (typeof FORMAT_LEVELS)[number];
export const FORMAT_LEVEL_LABELS: Record<FormatLevel, string> = {
  json_schema: '按给定格式输出',
  json_object: '只保证是 JSON',
  prompt: '只在提示词里要求',
};

const nameSchema = textSchema().min(1, '请填写供应商名称').max(50, '供应商名称最多 50 个字符');
const keySchema = z
  .string()
  .trim()
  .min(8, '密钥太短，请检查有没有复制完整')
  .max(4096, '密钥太长，请检查有没有多复制')
  .regex(/^[\x21-\x7e]+$/, '密钥里有空格、换行或中文，请重新复制');

const providerFields = {
  name: nameSchema,
  protocol: z.enum(PROTOCOLS, '请选择接口类型'),
  auth: z.enum(AUTH_METHODS, '请选择鉴权方式'),
  /** 接口地址。Bedrock 不填，由区域决定；Sand.ai 和 MiniMax 也不填，地址是固定的。 */
  baseUrl: textSchema().max(500, '接口地址最多 500 个字符').nullable(),
  /** Bedrock 填区域，MiniMax 填站点。 */
  region: z
    .string()
    .trim()
    .regex(/^(cn|intl|[a-z]{2,4}(-[a-z]{2,12}){1,3}-\d{1,2})$/, '区域的写法不对，例如 us-east-1')
    .nullable(),
  /** 只写入，不会再返回。 */
  key: keySchema,
};
export const newProviderInputSchema = z.strictObject({
  requestId: z.uuid(),
  ...providerFields,
  baseUrl: providerFields.baseUrl.default(null),
  region: providerFields.region.default(null),
  key: providerFields.key.optional(),
});
export type NewProviderInput = z.input<typeof newProviderInputSchema>;

const hasChanges = (input: object) => Object.keys(input).length > 2;
/** 改接口类型、地址、区域或鉴权方式时，要同时带上新密钥。 */
export const providerChangesSchema = z
  .strictObject({
    version: versionSchema,
    saveId: saveIdSchema,
    ...z.object(providerFields).partial().shape,
  })
  .refine(hasChanges, '没有要修改的内容');
export type ProviderChanges = z.input<typeof providerChangesSchema>;

/** 每百万 token 多少分。 */
const priceSchema = z
  .int('单价必须是以分为单位的整数')
  .min(0, '单价不能小于 0')
  .max(INTEGER_MAX, '单价过大')
  .nullable();
const textModelFields = {
  /** 供应商那边的模型名或编号，原样发过去。 */
  name: textSchema()
    .min(1, '请填写模型名')
    .max(300, '模型名最多 300 个字符')
    .regex(/^[\x21-\x7e]+$/, '模型名里不能有空格或中文，请照供应商的文档填写'),
  seesImages: z.boolean(),
  inputPerMillionCents: priceSchema,
  outputPerMillionCents: priceSchema,
};
export const newTextModelInputSchema = z.strictObject({
  requestId: z.uuid(),
  ...textModelFields,
  seesImages: textModelFields.seesImages.default(false),
  inputPerMillionCents: priceSchema.default(null),
  outputPerMillionCents: priceSchema.default(null),
});
export type NewTextModelInput = z.input<typeof newTextModelInputSchema>;
export const textModelChangesSchema = z
  .strictObject({
    version: versionSchema,
    saveId: saveIdSchema,
    ...z.object(textModelFields).partial().shape,
  })
  .refine(hasChanges, '没有要修改的内容');
export type TextModelChanges = z.input<typeof textModelChangesSchema>;

export const purposeChangesSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  /** null 表示没有选，用模拟的。 */
  modelId: z.uuid().nullable(),
});
export type PurposeChanges = z.input<typeof purposeChangesSchema>;

/** 一个图片用途用哪家的哪个图片模型。图片模型的列表写在程序里，不用另外添加，见 ImageModelOption。 */
export const picturePurposeChangesSchema = z.strictObject({
  version: versionSchema,
  saveId: saveIdSchema,
  /** null 表示用模拟的。 */
  image: z.strictObject({ providerId: z.uuid(), modelId: z.string().min(1).max(100) }).nullable(),
});
export type PicturePurposeChanges = z.input<typeof picturePurposeChangesSchema>;

/** 测试连接时依次核对的几件事。 */
export const TEST_STEPS = ['connect', 'auth', 'model', 'format'] as const;
export type TestStep = (typeof TEST_STEPS)[number];
/** unknown 是还没有测到，或者从结果里看不出来。 */
export type TestSteps = Record<TestStep, 'ok' | 'bad' | 'unknown'>;

/** 一次测试连接的结果。 */
export interface ConnectionTest {
  ok: boolean;
  /** 没有成功时是哪一种问题，和 @green-fruit/models 的 TextErrorCode 相同。 */
  problem: string | null;
  /** 给主人看的一句话：成功时说明能用到什么程度，失败时说明下一步怎么办。 */
  message: string;
  steps: TestSteps;
  formatLevel: FormatLevel | null;
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number } | null;
  durationMs: number;
  testedAt: string;
}

/** 测试模型固定的供应商。Sand.ai 只查余额，自部署的只看有没有这个模型，MiniMax 只查音色，都不花钱。 */
export interface VideoProviderTest {
  ok: boolean;
  message: string;
  /** 供应商账户里的余额，以分为单位。没有查到，或者没有余额这回事时为 null。 */
  balanceCents: number | null;
}

/**
 * 补齐以前保存的测试结果里没有的字段。结果原样存在数据库里，后来加的字段，旧的里面不会有。
 * 以后再加字段，也在这里写上没有时怎么办。
 */
export function completeConnectionTest(
  test: Partial<ConnectionTest> | null | undefined,
): ConnectionTest | null {
  if (!test) return null;
  return {
    ok: test.ok ?? false,
    problem: test.problem ?? null,
    message: test.message ?? '这是以前的测试结果，没有记下详情，请再测试一次',
    steps: {
      connect: 'unknown',
      auth: 'unknown',
      model: 'unknown',
      format: 'unknown',
      ...test.steps,
    },
    formatLevel: test.formatLevel ?? null,
    usage: test.usage ?? null,
    durationMs: test.durationMs ?? 0,
    testedAt: test.testedAt ?? new Date(0).toISOString(),
  };
}

export interface TextModelSettings {
  id: string;
  providerId: string;
  name: string;
  seesImages: boolean;
  inputPerMillionCents: number | null;
  outputPerMillionCents: number | null;
  /** 哪一级格式约束能用，还不知道时为 null。由系统记录，不影响 version。 */
  formatLevel: FormatLevel | null;
  /** 最近一次测试。改了连接方式或模型名就清空。不影响 version。 */
  lastTest: ConnectionTest | null;
  disabledAt: string | null;
  version: number;
  saveId: string;
}

/**
 * 保存过的密钥。只有末 4 位能看到，太短的密钥连末 4 位也不显示。
 * usable 为 false 时解不开，原因写在 problem 里，要重新填。
 */
export interface SavedKey {
  last4: string;
  usable: boolean;
  problem: string | null;
}

export interface Provider {
  id: string;
  name: string;
  protocol: Protocol;
  auth: AuthMethod;
  baseUrl: string | null;
  region: string | null;
  key: SavedKey | null;
  disabledAt: string | null;
  version: number;
  saveId: string;
  models: TextModelSettings[];
}

export interface PurposeSettings {
  purpose: Purpose;
  /** 文字模型的编号。图片用途不用它，总是 null。 */
  modelId: string | null;
  /** 图片用途选的供应商和图片模型，null 是用模拟的。文字用途总是 null。 */
  image: { providerId: string; modelId: string } | null;
  version: number;
  saveId: string;
}

/** “模型”页的全部内容。 */
export interface ModelSettings {
  /** 服务器有没有配置主密钥。没有时不能保存密钥，keyProblem 写明怎么办。 */
  canSaveKeys: boolean;
  keyProblem: string | null;
  providers: Provider[];
  purposes: PurposeSettings[];
  /** 能选的真实图片模型，跟着供应商的接口类型走。 */
  imageModels: ImageModelOption[];
  /** 全部视频模型，包括模拟的。 */
  videoModels: VideoModelOption[];
  /** 新建和导入的作品用哪个视频模型。 */
  videoDefault: VideoDefault;
  /** 角色的音色决定用不用真的配音，所以这里只有资料，没有要选的。 */
  speech: {
    models: SpeechModelOption[];
    /** 有几个角色选了真的音色，停用供应商会影响它们。 */
    characters: number;
  };
  /** 做歌和配乐的。没有要选的用途，各用各的机器。 */
  musicModels: MusicModelOption[];
  /** 已有的作品各自默认的视频模型，不跟着 videoDefault 变。最近改过的在前。 */
  works: Pick<Work, 'id' | 'name' | 'videoModel' | 'videoMode'>[];
}

/** 真的配音：哪个模型、在哪个站点、多少钱。 */
export interface SpeechModelOption {
  protocol: Protocol;
  site: MinimaxSite;
  label: string;
  priceNote: string;
  /** 每分钟最多合成几句。 */
  requestsPerMinute: number;
  /** 有几个能选的音色。 */
  voices: number;
}

/** 一个图片模型：在哪种供应商下面能用，在哪里运行，多少钱。 */
export interface ImageModelOption {
  id: string;
  label: string;
  /** 不收钱，例如自部署的。 */
  free: boolean;
  protocol: Protocol;
  /** 用哪个区域。和供应商填的区域无关。 */
  region: string;
  /** 每个用途一张多少分。为 null 是做不了这一种，不能选。 */
  cents: Record<PicturePurpose, number | null>;
  /** 地点的其他角度一张多少分，和全景不一样。做不了时为 null。 */
  otherCents: number | null;
  /** 是怎么换算的，例如“0.07 美元一张，按 1 美元 = 8 元算”。 */
  priceNote: string;
}
