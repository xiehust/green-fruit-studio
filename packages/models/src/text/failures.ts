import type { TextErrorCode } from '../text.ts';
import { BLOCKED_HINT } from './address.ts';
import type { Refusal } from './connection.ts';
import type { StopCause } from './watch.ts';

/**
 * 供应商明确回答的错误，只在内部使用。message 是对方的原文，可能带着请求头和密钥，
 * 只用来判断是哪一类，不能显示、记日志或放进别的错误里。
 */
export class ReportedError extends Error {
  readonly status: number | null;
  /** 对方给的错误类型和编号，按重要程度排列。 */
  readonly codes: string[];
  readonly text: string;

  constructor(status: number | null, codes: unknown[], text: unknown) {
    super('供应商返回了错误');
    this.status = status;
    this.codes = codes.filter((code): code is string => typeof code === 'string' && code !== '');
    this.text = typeof text === 'string' ? text : '';
  }
}

/** 收到的内容多得不正常，由我们中断。 */
export class TooLargeError extends Error {}

export interface Explained {
  code: TextErrorCode;
  hint: string;
  /** 可能是不支持这一级格式约束，可以降一级再试。请求没有执行，不花钱。 */
  tryLowerLevel?: boolean;
  /** 请求还没有发出就失败了，所以也不知道能不能连上。 */
  notSent?: boolean;
}

const BALANCE_CODES =
  /^(insufficient_quota|credit_balance_exhausted|billing_error|enforced_spend_limit_reached|\w+_(spend|usage)_limit_exceeded|minimax_(1008|2053|2067))$/;
const REFUSED_CODES = /^(content_policy_violation|content_filter|minimax_(1026|1027))$/;
const MODEL_CODES = /^(model_not_found|ResourceNotFoundException|minimax_(2022|2061|2068|2069))$/;
const AUTH_CODES =
  /^(authentication_error|permission_error|invalid_api_key|AccessDeniedException|UnrecognizedClientException|InvalidSignatureException|ExpiredTokenException|IncompleteSignatureException|CredentialsProviderError|minimax_(1004|2049))$/;
const BUSY_CODES =
  /^(rate_limit\w*|overloaded_error|slow_down|server_is_overloaded|ThrottlingException|ServiceUnavailableException|ModelNotReadyException|minimax_(1002|1039|1041|2045|2046|2047|2056|2062|2064))$/;
const TOO_LONG =
  /context_length_exceeded|request_too_large|prompt is too long|maximum context length|input is too long/i;
const MODEL_MISSING =
  /\bmodels?\b[^.\n]{0,120}\b(not exist|not found|not_found|identifier is invalid)|no such model/i;
const NEEDS_PROFILE = /on-demand throughput isn.t supported/i;
/** Bedrock 上的 Claude 写不出符合格式的内容时，用普通的参数错误返回，只能靠原文认出来。 */
const SCHEMA_NOT_MATCHED = /could not be completed to match the schema/i;
/**
 * 模型已经运行、之后才失败的，也会用 400 之类的状态码返回。这时可能已经扣费，不能当成没有执行。
 * 说的必须是生成出来的内容，不能是请求里的格式：“Failed to validate JSON schema”是不支持这种格式。
 * 编号 json_validate_failed 和“不符合格式”的说法来自 Groq。
 */
const FAILED_AFTER_RUN_CODES =
  /^(json_validate_failed|ModelErrorException|ModelTimeoutException|ModelStreamErrorException)$/;
const FAILED_AFTER_RUN =
  /generated json does not match the expected schema|failed to (generate|validate) json(?!\s*schema)|output limit was reached/i;
/** 这些状态码表示请求没有通过检查，模型没有运行。其他的 4xx 说不准，当成可能已经执行。 */
const NOT_RUN = new Set([
  400, 404, 405, 406, 410, 411, 413, 414, 415, 417, 422, 426, 431, 451, 501,
]);
/** 其中可能是因为不支持这一级格式约束的，才换一级再发。 */
const MAY_BE_FORMAT = new Set([400, 404, 415, 422, 501]);
/** 有的网关用 404 表示后面没有哪个模型支持这种格式，而不是没有这个模型。 */
const FORMAT_FIELD = /response_format|output_config|json_schema|structured output/i;
/** 账号的付款方式不行，订阅不了这个模型。状态码和没有权限的一样。 */
const PAYMENT = /INVALID_PAYMENT_INSTRUMENT|valid payment instrument/i;
const OUTPUT_LIMIT = /max_(completion_)?tokens|maximum tokens|maxTokens/i;

export interface ReportedContext {
  /** 已经开始回答，可能已经扣费。 */
  started: boolean;
  /** 用的是服务器自己的 AWS 身份，没有密钥可以重新填。 */
  awsIdentity: boolean;
  /** Bedrock 填的是区域，没有接口地址。 */
  isBedrock: boolean;
  /** 不是文字模型时，这几种情况的说法不同。 */
  wording?: { awsDenied: string; modelNotFound: string; check: string };
}

/** 供应商明确回答的错误是哪一类。 */
export function explainReported(
  error: ReportedError,
  { started, awsIdentity, isBedrock, wording }: ReportedContext,
): Explained {
  const { status, codes, text } = error;
  const is = (pattern: RegExp) => codes.some((code) => pattern.test(code));

  if (SCHEMA_NOT_MATCHED.test(text)) return { code: 'invalid_json', hint: HINTS.schemaNotMatched };
  if (is(REFUSED_CODES)) return { code: 'refused', hint: HINTS.refused };
  if (started)
    return { code: 'interrupted', hint: `供应商中途报错，没有写完${reason(error)}。${CHARGED}` };
  if (status === 424 || is(FAILED_AFTER_RUN_CODES) || FAILED_AFTER_RUN.test(text)) {
    return {
      code: 'interrupted',
      hint: `模型已经运行，但没有写出能用的内容${reason(error)}。${CHARGED}`,
    };
  }
  if (status === 402 || is(BALANCE_CODES)) return { code: 'rejected', hint: HINTS.balance };
  if (NEEDS_PROFILE.test(text)) return { code: 'model_not_found', hint: HINTS.needsProfile };
  const isFormat404 = status === 404 && !is(MODEL_CODES) && FORMAT_FIELD.test(text);
  if (is(MODEL_CODES) || (status === 404 && !isFormat404) || MODEL_MISSING.test(text)) {
    const hint =
      wording?.modelNotFound ?? (isBedrock ? HINTS.bedrockModelNotFound : HINTS.modelNotFound);
    return { code: 'model_not_found', hint };
  }
  if (isBedrock && PAYMENT.test(text)) return { code: 'rejected', hint: HINTS.awsPayment };
  if (status === 401 || status === 403 || is(AUTH_CODES)) {
    return {
      code: 'unauthorized',
      hint: awsIdentity ? awsHint(is, wording?.awsDenied) : HINTS.unauthorized,
      notSent: is(/^CredentialsProviderError$/),
    };
  }
  if ((status !== null && [429, 503, 529].includes(status)) || is(BUSY_CODES)) {
    return { code: 'rate_limited', hint: HINTS.busy };
  }
  if (status === 413 || TOO_LONG.test([...codes, text].join('\n'))) {
    return { code: 'rejected', hint: HINTS.tooLong };
  }
  if (status !== null && NOT_RUN.has(status)) {
    const limit = OUTPUT_LIMIT.test([...codes, text].join('\n')) ? HINTS.outputLimit : '';
    return {
      code: 'rejected',
      hint: `供应商没有接受这个请求${reason(error)}。${limit}${wording?.check ?? `请核对${isBedrock ? '区域和模型编号' : '接口类型、地址和模型名'}`}`,
      tryLowerLevel: MAY_BE_FORMAT.has(status),
    };
  }
  return { code: 'interrupted', hint: `供应商内部出错${reason(error)}。${CHARGED}` };
}

/** 用服务器的 AWS 身份时，问题在服务器上，不在这里的设置。 */
function awsHint(is: (pattern: RegExp) => boolean, denied = HINTS.awsDenied): string {
  if (is(/^CredentialsProviderError$/)) return HINTS.awsMissing;
  if (is(/^AccessDeniedException$/)) return denied;
  return HINTS.awsInvalid;
}

/** 状态码，加上看起来确实是错误编号的那一个。对方的原文一律不显示。 */
function reason({ status, codes }: ReportedError): string {
  // 密钥里几乎总有数字或大小写混用，这样的一律不显示。
  const code = codes.find((one) => /^([a-z]+(_[a-z]+)+(_\d{1,5})?|([A-Z][a-z]+){2,6})$/.test(one));
  const parts = [
    ...(status ? [`HTTP ${status}`] : []),
    ...(code && code.length < 60 ? [code] : []),
  ];
  return parts.length > 0 ? `（${parts.join('，')}）` : '';
}

export function explainRefusal(refusal: Refusal): Explained {
  switch (refusal) {
    case 'blocked_address':
      return { code: 'unreachable', hint: BLOCKED_HINT };
    case 'insecure':
      return { code: 'unreachable', hint: HINTS.insecure };
    case 'redirect':
      return { code: 'unreachable', hint: HINTS.redirect };
    case 'web_page':
      return { code: 'rejected', hint: HINTS.webPage };
  }
}

export function explainStop(cause: StopCause, sent: boolean): Explained {
  if (!sent) {
    return cause === 'cancelled'
      ? { code: 'unreachable', hint: '还没有连上就取消了，没有花钱' }
      : { code: 'unreachable', hint: HINTS.connectTimeout };
  }
  switch (cause) {
    case 'timeout':
      return { code: 'timeout', hint: `模型太久没有新内容，已经不再等。${CHARGED}` };
    case 'cancelled':
      return { code: 'interrupted', hint: `已经取消。${CHARGED}` };
    case 'too_large':
      return { code: 'interrupted', hint: `模型返回的内容多得不正常，已经中断。${CHARGED}` };
  }
}

/** 没有连上的具体原因。 */
export function explainUnreachable(error: unknown): Explained {
  const codes = codesOf(error).join(' ');
  const hint = /ENOTFOUND|EAI_AGAIN|ENODATA/.test(codes)
    ? '找不到这个地址。请检查有没有写错，以及服务器能不能上网'
    : /ECONNREFUSED/.test(codes)
      ? '这个地址上没有服务在运行。请检查地址和端口，以及模型服务有没有启动'
      : /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO/.test(codes)
        ? '对方的 HTTPS 证书有问题，没有发出密钥。请检查地址有没有写错，或请对方更新证书'
        : HINTS.connectTimeout;
  return { code: 'unreachable', hint };
}

/** 错误和引起它的错误的编号。 */
function codesOf(error: unknown): string[] {
  const codes: string[] = [];
  for (let one = error; one instanceof Error && codes.length < 10; one = one.cause) {
    const { code } = one as NodeJS.ErrnoException;
    codes.push(typeof code === 'string' ? code : one.name);
    if (one instanceof AggregateError) codes.push(...one.errors.flatMap(codesOf));
  }
  return codes;
}

export const CHARGED = '可能已经扣费，请看供应商的账单';
const AWS_CHECK =
  '在运行接口服务的机器上执行 aws sts get-caller-identity，能看到现在用的是哪个身份';
export const HINTS = {
  unauthorized:
    '密钥不对、已经失效，或没有权限。请核对后重新填写；密钥没问题的话，再看鉴权方式选得对不对，以及账号有没有开通这个模型',
  awsMissing: `服务器上没有可用的 AWS 身份，没有发出请求。${AWS_CHECK}。没有身份的话，给服务器绑定一个 IAM 角色，或改用 Bedrock API 密钥`,
  awsInvalid: `服务器的 AWS 身份不对或已经过期。${AWS_CHECK}，更新之后再试`,
  awsDenied: `服务器的 AWS 身份没有权限用这个模型。请在 AWS 的 IAM 控制台给它加上 bedrock:InvokeModelWithResponseStream 权限，范围要包括这个模型和它的推理配置，并确认账号能用这个模型。${AWS_CHECK}`,
  awsPayment:
    'AWS 账号的付款方式有问题，用不了这个模型，这次没有执行。请到 AWS 的账单页面（Billing）检查付款方式，改好之后过几分钟再试',
  modelNotFound:
    '没有这个模型，或账号还没有开通它。请照供应商的文档核对模型名；模型名没问题的话，再检查接口地址有没有少写一段，例如 /v1',
  bedrockModelNotFound:
    '没有这个模型，或者账号在这个区域还不能用它。请核对模型编号和区域；新模型要填推理配置编号，例如以 global. 或 us. 开头的那种',
  needsProfile: '这个模型不能直接用模型编号，请改填推理配置编号，例如以 global. 或 us. 开头的那种',
  busy: '供应商现在太忙，或者用得太快了。这次没有执行，请过几分钟再试',
  balance: '账户余额或额度不够，请到供应商那里充值或提高额度',
  tooLong: '内容太长，超过了这个模型一次能处理的长度。请换一个能处理更长内容的模型，或把内容分开',
  outputLimit: '一次最多输出的长度可能超过了这个模型的上限。',
  insecure:
    '这个地址用的是 http，密钥会明文传输，没有发出请求。请改用 https；本机或内网的模型，请在服务器的环境变量 MODEL_ALLOWED_HOSTS 里放行',
  redirect: '对方要求跳转到别的地址。为了不把密钥交给别人，没有跟过去。请直接填写最终的地址',
  webPage: '这个地址返回的是网页，不是模型接口。请检查有没有少写一段，例如 /v1',
  connectTimeout: '连不上这个地址。请检查地址和端口，以及服务器能不能访问它',
  refused: '模型或供应商的安全检查拒绝了这段内容。可以改动内容后再试，或换一个模型',
  truncated: '内容太长，模型没有写完就到了输出上限。请换一个输出上限更高的模型，或把内容分开',
  invalidJson: '模型没有按要求只返回一份 JSON。可以再试一次；经常这样的话，请换一个模型',
  schemaNotMatched:
    '模型没能写出符合格式的内容，这次的不能用，但可能已经扣费。可以再试一次；经常这样的话，请换一个模型',
  stopped: `模型没有写完就停下了，内容不完整。${CHARGED}`,
  brokenOff: `连接中途断开，内容不完整。${CHARGED}`,
};
