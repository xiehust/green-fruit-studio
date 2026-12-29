import { z } from 'zod';
import { INTEGER_MAX, saveIdSchema, textSchema, versionSchema } from './text.ts';

/** 文字模型的接口。 */
export const TEXT_PROTOCOLS = ['openai', 'anthropic', 'bedrock'] as const;
export type TextProtocol = (typeof TEXT_PROTOCOLS)[number];
/** 视频模型的接口。地址是固定的，不由人填；模型也是固定的，不用另外添加。每种最多一个供应商。 */
export const VIDEO_PROTOCOLS = ['sand_ai'] as const;
export type VideoProtocol = (typeof VIDEO_PROTOCOLS)[number];
/** 供应商用哪种接口。 */
export const PROTOCOLS = [...TEXT_PROTOCOLS, ...VIDEO_PROTOCOLS] as const;
export type Protocol = (typeof PROTOCOLS)[number];
export const isVideoProtocol = (protocol: Protocol): protocol is VideoProtocol =>
  (VIDEO_PROTOCOLS as readonly string[]).includes(protocol);
export const PROTOCOL_LABELS: Record<Protocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic Messages',
  bedrock: 'Amazon Bedrock',
  sand_ai: 'Sand.ai（MAGI-2 视频）',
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
};
export const needsKey = (auth: AuthMethod) => auth === 'bearer' || auth === 'x_api_key';

/** 多粘贴的部分：程序会自己加上具体的接口路径。 */
const EXTRA_PATHS = {
  openai: /\/chat\/completions$/,
  anthropic: /(\/v1)?(\/messages)?$/,
};

/**
 * 把接口地址整理成保存时的写法。只是写法不同的地址，整理之后相同。写得不对时返回 null，
 * 由接口服务说明原因。
 */
export function normalizeBaseUrl(
  value: string,
  protocol: Exclude<TextProtocol, 'bedrock'>,
): string | null {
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

/** 流程里需要模型的一步。每个用途有一个默认模型。 */
export const PURPOSES = ['split_script'] as const;
export type Purpose = (typeof PURPOSES)[number];
export const PURPOSE_LABELS: Record<Purpose, string> = { split_script: '拆剧本' };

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
  /** 接口地址。Bedrock 不填，由区域决定；视频供应商也不填，地址是固定的。 */
  baseUrl: textSchema().max(500, '接口地址最多 500 个字符').nullable(),
  /** 只有 Bedrock 填。 */
  region: z
    .string()
    .trim()
    .regex(/^[a-z]{2,4}(-[a-z]{2,12}){1,3}-\d{1,2}$/, '区域的写法不对，例如 us-east-1')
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
  /** null 表示不设默认模型。 */
  modelId: z.uuid().nullable(),
});
export type PurposeChanges = z.input<typeof purposeChangesSchema>;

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

/** 测试视频供应商的结果。只查余额，不花钱。 */
export interface VideoProviderTest {
  ok: boolean;
  message: string;
  /** 供应商账户里的余额，以分为单位。没有查到时为 null。 */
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
  modelId: string | null;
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
}
