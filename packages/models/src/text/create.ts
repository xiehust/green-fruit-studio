import type { AuthMethod, FormatLevel } from '@green-fruit/shared';
import {
  type TextModel,
  TextModelError,
  type TextPartial,
  type TextRequest,
  type TextResult,
} from '../text.ts';
import type { AllowedHosts } from './address.ts';
import { anthropicProtocol } from './anthropic.ts';
import { bedrockProtocol } from './bedrock.ts';
import type { BedrockOverrides } from './bedrock-client.ts';
import { NotConnectedError, RefusedError, type Resolve } from './connection.ts';
import {
  type Explained,
  explainRefusal,
  explainReported,
  explainStop,
  explainUnreachable,
  HINTS,
  type ReportedContext,
  ReportedError,
  TooLargeError,
} from './failures.ts';
import { extractJson, formatInstructions, portableSchema } from './json.ts';
import { openaiProtocol } from './openai.ts';
import type { Prompt, Protocol, Reply } from './protocol.ts';
import { DEFAULT_LIMITS, type Limits, startWatch } from './watch.ts';

/** 怎样连上一个模型。key 是解密后的密钥，只留在内存里。 */
export type TextConnection = { model: string; key: string | null } & (
  | { protocol: 'openai' | 'anthropic'; auth: AuthMethod; baseUrl: string }
  | { protocol: 'bedrock'; region: string }
);

export interface ClientOptions {
  allowedHosts: AllowedHosts;
  limits?: Partial<Limits>;
  /** 下面两项只在测试时用。 */
  resolve?: Resolve;
  bedrock?: BedrockOverrides;
}

/** 一次请求的结果：不是抛出，因为测试连接和降级都要看原因。 */
export type Attempt =
  { ok: true; reply: Reply } | { ok: false; explained: Explained; reply: Reply };

export interface Client {
  levels: readonly FormatLevel[];
  attempt(
    level: FormatLevel,
    prompt: Prompt,
    options?: Pick<TextRequest, 'signal' | 'onProgress'>,
  ): Promise<Attempt>;
}

export function createClient(connection: TextConnection, options: ClientOptions): Client {
  const protocol = protocolFor(connection, options);
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const { key } = connection;
  const isBedrock = connection.protocol === 'bedrock';
  const awsIdentity = isBedrock && !key;
  const hideKey = (text: string) => (key ? text.replaceAll(key, '***') : text);

  return {
    levels: protocol.levels,
    async attempt(level, prompt, { signal, onProgress } = {}) {
      const reply: Reply = {
        text: '',
        usage: null,
        requestId: null,
        started: false,
        finish: null,
      };
      const watch = startWatch(limits, signal);
      let failed: { error: unknown } | null = null;
      try {
        await protocol.send({
          ...prompt,
          level,
          reply,
          signal: watch.signal,
          onBytes: watch.onBytes,
          onContent: watch.onContent,
          onText(text) {
            watch.onContent();
            reply.text += text;
            try {
              onProgress?.(reply.text.length);
            } catch {
              // 进度只用来显示，出错也不能丢掉正在收的内容。
            }
          },
        });
      } catch (error) {
        failed = { error };
      } finally {
        watch.end();
      }
      // 我们自己中断时，有的 SDK 不抛出，只是提前结束，所以先看是不是自己中断的。
      const cause = watch.cause();
      const problem = cause
        ? explainStop(cause, !(failed?.error instanceof NotConnectedError))
        : failed && explainError(failed.error, { started: reply.started, awsIdentity, isBedrock });
      reply.text = hideKey(reply.text);
      // 编号由对方给，只留下看起来正常的。
      if (
        !/^[\w.:/=+-]{1,200}$/.test(reply.requestId ?? '') ||
        (key && reply.requestId?.includes(key))
      ) {
        reply.requestId = null;
      }
      // 已经写明结束了，后面才断开，内容仍然是完整的，不丢掉。
      if (reply.finish === 'complete') return { ok: true, reply };
      const explained: Explained = explainFinish(reply.finish) ??
        problem ?? { code: 'interrupted', hint: HINTS.brokenOff };
      return { ok: false, explained: { ...explained, hint: hideKey(explained.hint) }, reply };
    },
  };
}

function protocolFor(connection: TextConnection, options: ClientOptions): Protocol {
  const guarded = { allowedHosts: options.allowedHosts, resolve: options.resolve };
  switch (connection.protocol) {
    case 'openai':
      return openaiProtocol(connection, guarded);
    case 'anthropic':
      return anthropicProtocol(connection, guarded);
    case 'bedrock':
      return bedrockProtocol(connection, options.bedrock, options.resolve);
  }
}

function explainError(error: unknown, context: ReportedContext): Explained {
  if (error instanceof RefusedError) return explainRefusal(error.refusal);
  if (error instanceof TooLargeError) return explainStop('too_large', true);
  if (error instanceof ReportedError) return explainReported(error, context);
  if (error instanceof NotConnectedError) return explainUnreachable(error.cause);
  return { code: 'interrupted', hint: HINTS.brokenOff };
}

function explainFinish(finish: Reply['finish']): Explained | null {
  switch (finish) {
    case 'truncated':
      return { code: 'truncated', hint: HINTS.truncated };
    case 'refused':
      return { code: 'refused', hint: HINTS.refused };
    case 'schema_not_matched':
      return { code: 'invalid_json', hint: HINTS.schemaNotMatched };
    case 'stopped':
      return { code: 'interrupted', hint: HINTS.stopped };
    default:
      return null;
  }
}

/** 在提示词里写明格式。放在固定的说明后面，仍然能缓存。 */
export const withInstructions = (request: Prompt): Prompt => ({
  system: `${request.system}\n\n${formatInstructions(request.schema.json)}`,
  user: request.user,
  schema: request.schema,
  maxOutputTokens: request.maxOutputTokens,
});

export interface TextModelOptions extends ClientOptions {
  label: string;
  /** 以前记住的、能用的那一级格式约束。 */
  formatLevel?: FormatLevel | null;
  /** 发现了能用的那一级，保存下来，下次直接用。 */
  onFormatLevel?(level: FormatLevel): Promise<void>;
}

/** 按连接方式建立一个真实的文字模型。 */
export function createTextModel(connection: TextConnection, options: TextModelOptions): TextModel {
  const client = createClient(connection, options);
  let known = options.formatLevel ?? null;

  async function remember(level: FormatLevel) {
    if (level === known) return;
    known = level;
    // 记不下来只是下次再试一遍，不能因此丢掉已经付费的结果。
    await options.onFormatLevel?.(level).catch(() => {});
  }

  return {
    label: options.label,
    simulated: false,
    async generateJson(request): Promise<TextResult> {
      // 格式本身写错时在这里直接抛出，不要当成连接问题。
      portableSchema(request.schema.json);
      const prompt = withInstructions(request);
      const first = Math.max(known ? client.levels.indexOf(known) : 0, 0);
      for (const level of client.levels.slice(first)) {
        const next = client.levels[client.levels.indexOf(level) + 1];
        const attempt = await client.attempt(level, prompt, request);
        const { text: raw, usage, requestId } = attempt.reply;
        const partial: TextPartial | null = raw || usage ? { raw, usage } : null;
        if (!attempt.ok) {
          // 只在供应商明确没有执行时才换一级再发，不会重复花钱。
          if (attempt.explained.tryLowerLevel && next) continue;
          throw new TextModelError(attempt.explained.code, attempt.explained.hint, partial);
        }
        const json = extractJson(raw);
        if (!json) {
          // 对方接受了这一级，但没有起作用。还没有确认过的话，下次用低一级的。
          if (known === null && next) await remember(next);
          throw new TextModelError('invalid_json', HINTS.invalidJson, partial);
        }
        await remember(level);
        return { value: json.value, raw, model: connection.model, usage, requestId };
      }
      throw new Error('没有可用的格式约束');
    },
  };
}
