import {
  type BreakdownFailure,
  concludeBreakdown,
  INTERRUPTED,
  transitions,
} from '@green-fruit/jobs';
import {
  type BreakdownInput,
  readAnswer,
  type TextErrorCode,
  type TextModel,
  TextModelError,
  type TextResult,
  writeRetryRequest,
} from '@green-fruit/models';
import { readSource } from '@green-fruit/shared';
import { type Context, type JobRow, messageOf, persist } from './context.ts';

/** 一共问几次。第二次带着第一次的具体错误。 */
const MAX_REQUESTS = 2;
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
  let failure: BreakdownFailure | null = null;

  for (let number = 1; number <= MAX_REQUESTS && !failure; number += 1) {
    const answer = await ask(model, { ...request, onProgress: reportProgress(db, job.id) });
    failure = answer.failure;
    if (!answer.received) break;
    const { value, raw, usage } = answer.received;
    const problems = failure
      ? [failure.problem]
      : value === undefined
        ? ['输出不是合法的 JSON']
        : readAnswer(source, input.title, value).problems;
    await persist(`任务 ${job.id} 的回答`, () =>
      transitions.saveAnswer(db, job.id, { number, raw, value, problems, usage }),
    );
    if (problems.length === 0) break;
    request = writeRetryRequest(input.request, { raw, problems });
  }
  await persist(`任务 ${job.id} 的拆分稿`, () => concludeBreakdown(db, job.id, failure));
}

interface Answer {
  /** 收到的内容，可能不完整。什么都没有收到时为 null。 */
  received: (Pick<TextResult, 'raw' | 'usage'> & { value: unknown }) | null;
  /** 不能再问的错误。只是不合格时为 null，还可以重问一次。 */
  failure: BreakdownFailure | null;
}

async function ask(
  model: TextModel,
  request: Parameters<TextModel['generateJson']>[0],
): Promise<Answer> {
  try {
    return { received: await model.generateJson(request), failure: null };
  } catch (error) {
    // 不认识的错误不能断定没有执行。
    if (!(error instanceof TextModelError)) {
      console.error('文字模型出错', messageOf(error));
      return { received: null, failure: { problem: INTERRUPTED, cost: 'unknown' } };
    }
    const { code, hint, partial } = error;
    const received = partial && { ...partial, value: undefined };
    if (code === 'invalid_json') {
      return { received: received ?? { raw: '', usage: null, value: undefined }, failure: null };
    }
    if (NOT_RUN.has(code)) return { received: null, failure: { problem: hint, cost: 'none' } };
    const isInterrupted = code === 'timeout' || code === 'interrupted';
    return {
      received,
      failure: {
        problem: isInterrupted ? `${INTERRUPTED}：${hint}` : hint,
        cost: partial?.usage ? 'recorded' : 'unknown',
      },
    };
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
