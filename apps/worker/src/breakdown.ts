import {
  concludeBreakdown,
  INTERRUPTED,
  transitions,
  type UnansweredRequest,
} from '@green-fruit/jobs';
import {
  BREAKDOWN_REQUESTS_MAX,
  type BreakdownInput,
  isPlausibleUsage,
  readAnswer,
  type TextErrorCode,
  type TextModel,
  TextModelError,
  type TextResult,
  writeRetryRequest,
} from '@green-fruit/models';
import { readSource, type ScriptSource, toStorable } from '@green-fruit/shared';
import { type Context, type JobRow, messageOf, persist } from './context.ts';

const PROGRESS_INTERVAL_MS = 1000;

/** 确定没有执行，也就没有花钱。 */
const NOT_RUN: ReadonlySet<TextErrorCode> = new Set([
  'unreachable',
  'unauthorized',
  'model_not_found',
  'rate_limited',
  'rejected',
]);

/**
 * 拆一集剧本。每收到一次回答先存下，再核对；不合格时带着错误重问一次，仍不合格就用能用的部分。
 * 除了这一次重问，任何失败都不自动再请求，由主人决定要不要重试。
 */
export async function splitScript(
  { db }: Pick<Context, 'db'>,
  job: JobRow,
  model: TextModel,
): Promise<void> {
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const input = job.input as BreakdownInput;
  const source = readSource(input.paragraphs);
  let request = input.request;
  let unanswered: UnansweredRequest | null = null;

  for (let number = 1; number <= BREAKDOWN_REQUESTS_MAX; number += 1) {
    const answer = await ask(model, { ...request, onProgress: reportProgress(db, job.id) });
    if ('unanswered' in answer) {
      unanswered = answer.unanswered;
      break;
    }
    const { raw, value } = answer;
    const { usage, note } = usableUsage(job.id, request, answer.usage);
    const checked = answer.failure === null ? check(source, input.title, value) : null;
    const failure = checked ? null : (answer.failure ?? CHECK_FAILED);
    const problems = checked ?? [failure ?? ''];
    await persist(`任务 ${job.id} 的回答`, () =>
      transitions.saveAnswer(db, job.id, { number, raw, value, problems, failure, usage, note }),
    );
    if (failure !== null || problems.length === 0) break;
    request = writeRetryRequest(input.request, { raw: toStorable(raw), problems });
  }
  // 回答已经存下。建不成拆分稿时交给 recoverInterrupted，它试满次数就结束，不会一直占着名额。
  await persist(`任务 ${job.id} 的拆分稿`, () => concludeBreakdown(db, job.id, unanswered), {
    onlyWhileUnavailable: true,
  });
}

/** 离谱的用量当作没有给，按预计的记账。报告的是多少写进任务记录，之后能拿去问供应商。 */
export function usableUsage(
  jobId: string,
  request: BreakdownInput['request'],
  usage: TextResult['usage'],
): Pick<TextResult, 'usage'> & { note: string } {
  if (!usage || isPlausibleUsage(request, usage)) return { usage, note: '' };
  console.error(`任务 ${jobId}：供应商报告的用量不合理，按预计的记`, usage);
  const note = `供应商报告的用量不合理（输入 ${usage.inputTokens}、输出 ${usage.outputTokens} 个 token），按预计的记`;
  return { usage: null, note };
}

const CHECK_FAILED = '程序核对这次回答时出错了';

/** 哪里不合格。核对时不管出什么错，都不能抛出，因为回答还没有存下。返回 null 是没有核对成。 */
function check(source: ScriptSource, title: string, value: unknown): string[] | null {
  if (value === undefined) return ['输出不是合法的 JSON'];
  try {
    return readAnswer(source, title, value).problems.map(toStorable);
  } catch (error) {
    console.error(CHECK_FAILED, error);
    return null;
  }
}

type Answer =
  /** 收到了内容或用量，可能不完整。failure 是没有正常写完的原因；写完了、只是不合格时为 null。 */
  | (Pick<TextResult, 'raw' | 'usage'> & { value: unknown; failure: string | null })
  /** 什么都没有收到。 */
  | { unanswered: UnansweredRequest };

/** 问一次。不抛出，因为没有收到和收到了不能用的，之后的处理不同。 */
export async function ask(
  model: TextModel,
  request: Parameters<TextModel['generateJson']>[0],
): Promise<Answer> {
  try {
    return { ...(await model.generateJson(request)), failure: null };
  } catch (error) {
    // 不认识的错误不能断定没有执行。
    if (!(error instanceof TextModelError)) {
      console.error('文字模型出错', messageOf(error));
      return { unanswered: { problem: INTERRUPTED, mayCost: true } };
    }
    const { code, hint, partial } = error;
    const nothing = { raw: '', usage: null };
    // 已经写完，只是不能用，所以可以重问。对方没有给内容和用量时也一样，费用按预计的记。
    if (code === 'invalid_json') {
      return { ...(partial ?? nothing), value: undefined, failure: null };
    }
    if (NOT_RUN.has(code)) return { unanswered: { problem: hint, mayCost: false } };
    if (!partial) return { unanswered: { problem: hint, mayCost: true } };
    return { ...partial, value: undefined, failure: hint };
  }
}

/** 最多每秒写一次。写不进去也不影响结果。 */
function reportProgress(db: Context['db'], jobId: string) {
  let reportedAt = 0;
  return (receivedChars: number) => {
    if (Date.now() - reportedAt < PROGRESS_INTERVAL_MS) return;
    reportedAt = Date.now();
    transitions.updateReceived(db, jobId, receivedChars).catch(() => {});
  };
}
