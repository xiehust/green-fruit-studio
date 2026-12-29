import { FORMAT_LEVEL_LABELS, type FormatLevel } from '@green-fruit/shared';
import type { TextErrorCode, TextUsage } from '../text.ts';
import {
  type ClientOptions,
  createClient,
  type TextConnection,
  withInstructions,
} from './create.ts';
import { extractJson } from './json.ts';
import type { Prompt } from './protocol.ts';

export interface ProbeResult {
  ok: boolean;
  problem: TextErrorCode | null;
  message: string;
  formatLevel: FormatLevel | null;
  usage: TextUsage | null;
  durationMs: number;
}

/** 测试时人在等着，不等太久。第一次使用一种格式时，有的供应商要准备一两分钟。 */
const PROBE_LIMITS = { silentMs: 150_000, stalledMs: 180_000 };
/** 思考也算在输出里，太小会在思考时就用完。只是上限，实际只会用几十到几百。 */
const PROBE_MAX_OUTPUT_TOKENS = 4096;

/** 这些问题说明模型没有运行，不会扣费。 */
const NOT_RUN: ReadonlySet<TextErrorCode> = new Set([
  'unreachable',
  'unauthorized',
  'model_not_found',
  'rate_limited',
  'rejected',
]);

const MARK = 'green-fruit';
const PROBE: Prompt = {
  system: '这是一次连接测试，请尽量简短。',
  user: '请用一个 JSON 对象回答：你准备好了吗？',
  schema: {
    name: 'connection_test',
    json: {
      type: 'object',
      properties: { studio_ready: { type: 'boolean' }, studio_mark: { const: MARK } },
      required: ['studio_ready', 'studio_mark'],
      additionalProperties: false,
    },
  },
  maxOutputTokens: PROBE_MAX_OUTPUT_TOKENS,
};

/**
 * 每一级格式约束怎样才算真的起作用。有的兼容服务会悄悄忽略不认识的参数，所以前两级不在提示词里
 * 写出格式，只看结果：字段名和固定值只有真的按格式约束时才写得对。
 */
const CHECKS: Record<FormatLevel, { prompt: Prompt; works(raw: string): boolean }> = {
  json_schema: { prompt: PROBE, works: (raw) => matches(extractJson(raw)?.value) },
  json_object: { prompt: PROBE, works: isJson },
  prompt: { prompt: withInstructions(PROBE), works: (raw) => matches(extractJson(raw)?.value) },
};

function matches(value: unknown): boolean {
  const answer = value as { studio_ready?: unknown; studio_mark?: unknown } | null | undefined;
  return typeof answer?.studio_ready === 'boolean' && answer.studio_mark === MARK;
}

function isJson(raw: string): boolean {
  try {
    return typeof JSON.parse(raw) === 'object';
  } catch {
    return false;
  }
}

/** 测试连接：最多发三次很小的请求，找出能连上、鉴权和模型名都对，以及哪一级格式约束能用。 */
export async function probeTextModel(
  connection: TextConnection,
  options: ClientOptions,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  const startedAt = performance.now();
  const client = createClient(connection, {
    ...options,
    limits: { ...PROBE_LIMITS, ...options.limits },
  });
  let usage: TextUsage | null = null;
  /** 模型已经运行、可能扣了费的有几次，其中几次没有给用量。 */
  let ran = 0;
  let withoutUsage = 0;
  const done = (result: Pick<ProbeResult, 'ok' | 'problem' | 'message' | 'formatLevel'>) => ({
    ...result,
    message: [
      result.message,
      // 最后一次没有执行，不等于前面的也没有。
      ...(result.problem && NOT_RUN.has(result.problem) && ran > 0
        ? [`在这之前已经发过 ${ran} 次请求，可能已经扣费`]
        : []),
      ...(usage && withoutUsage > 0
        ? [`有 ${withoutUsage} 次请求没有给用量，所以显示的用量偏少`]
        : []),
    ].join('。'),
    usage,
    durationMs: Math.round(performance.now() - startedAt),
  });

  for (const [index, level] of client.levels.entries()) {
    const isLast = index === client.levels.length - 1;
    const { prompt, works } = CHECKS[level];
    const attempt = await client.attempt(level, prompt, signal ? { signal } : {});
    usage = add(usage, attempt.reply.usage);
    if (attempt.ok || !NOT_RUN.has(attempt.explained.code)) {
      ran++;
      if (!attempt.reply.usage) withoutUsage++;
    }
    if (attempt.ok && works(attempt.reply.text)) {
      return done({
        ok: true,
        problem: null,
        message: `连接正常。格式约束：${FORMAT_LEVEL_LABELS[level]}`,
        formatLevel: level,
      });
    }
    if (attempt.ok) {
      if (!isLast) continue;
      return done({
        ok: false,
        problem: 'invalid_json',
        message:
          '能连上，密钥和模型名也对，但模型没有按要求的格式回答，拆剧本时会经常出错。建议换一个模型',
        formatLevel: null,
      });
    }
    const { code, hint, tryLowerLevel } = attempt.explained;
    if (tryLowerLevel && !isLast) continue;
    return done({ ok: false, problem: code, message: hint, formatLevel: null });
  }
  throw new Error('没有可用的格式约束');
}

const add = (one: TextUsage | null, two: TextUsage | null): TextUsage | null =>
  one && two
    ? {
        inputTokens: one.inputTokens + two.inputTokens,
        outputTokens: one.outputTokens + two.outputTokens,
        cachedInputTokens: one.cachedInputTokens + two.cachedInputTokens,
      }
    : (one ?? two);
