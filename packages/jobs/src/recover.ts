import type { Database } from '@green-fruit/db';
import {
  type BreakdownInput,
  estimateUsage,
  isBetterAnswer,
  type ReadAnswer,
  readAnswer,
  textCents,
} from '@green-fruit/models';
import { readSource, shotsOf, type TextTokens } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { failBreakdown, finishBreakdown, markUnknown } from './transitions.ts';

/** 最后一次请求没有得到能用的回答时的原因。 */
export interface BreakdownFailure {
  problem: string;
  /** 这一次请求的花费：没有执行、用量已经随回答存下，或者不知道，按预计的记。 */
  cost: 'none' | 'recorded' | 'unknown';
}

/**
 * 拆分任务结束：从已经存下的回答里选最好的一次建成拆分稿；一次能用的都没有，就标为失败。
 * 正常做完、最后一次请求出错、后台中断之后重启，都走这里，所以付过钱的回答不会白费。
 */
export async function concludeBreakdown(
  db: Kysely<Database>,
  jobId: string,
  failure: BreakdownFailure | null,
): Promise<boolean> {
  const job = await db
    .selectFrom('jobs')
    .select(['id', 'input', 'usage', 'created_by', 'script_episode_id'])
    .where('id', '=', jobId)
    .executeTakeFirstOrThrow();
  const answers = await db
    .selectFrom('job_answers')
    .select('value')
    .where('job_id', '=', jobId)
    .orderBy('number')
    .execute();
  const input = job.input as BreakdownInput;
  const source = readSource(input.paragraphs);
  const best = answers.reduce<ReadAnswer | null>((chosen, { value }) => {
    if (value === null) return chosen;
    const next = readAnswer(source, input.title, JSON.parse(value));
    return !chosen || isBetterAnswer(next, chosen) ? next : chosen;
  }, null);

  const usage = job.usage as TextTokens | null;
  const wasRun = answers.length > 0 || (failure !== null && failure.cost !== 'none');
  const cents = wasRun ? costOf(input, { usage, answered: answers.length, failure }) : null;
  const spent = describeUsage(input, usage);
  const reason = failure ? `，因为后来${failure.problem}` : '';

  const content = best?.content;
  if (best && content && shotsOf(content).length > 0) {
    const counts = `拆成 ${content.scenes.length} 场、${shotsOf(content).length} 个镜头`;
    const which = failure ? `用的是已经收到的回答${reason}。` : '';
    return finishBreakdown(
      db,
      { id: job.id, createdBy: job.created_by, scriptEpisodeId: job.script_episode_id ?? '' },
      best,
      cents ?? 0,
      `${counts}。${which}${spent}`,
    );
  }
  const problem = failure?.problem ?? '模型的回答里没有能用的镜头。可以重试，或者换一个模型';
  return failBreakdown(db, job.id, problem, cents);
}

function costOf(
  { price, request }: BreakdownInput,
  {
    usage,
    answered,
    failure,
  }: { usage: TextTokens | null; answered: number; failure: BreakdownFailure | null },
): number {
  const estimate = textCents(price, estimateUsage(request));
  // 供应商没有给用量时，也按预计的记。
  const known = usage ? textCents(price, usage) : estimate * answered;
  return failure?.cost === 'unknown' ? known + estimate : known;
}

function describeUsage({ price }: BreakdownInput, usage: TextTokens | null): string {
  const count = usage
    ? `用量：输入 ${usage.inputTokens}，输出 ${usage.outputTokens}`
    : '供应商没有给用量';
  return price ? count : `${count}。没有填单价，只记用量`;
}

/**
 * 停在“提交中”、却没有人在处理的，都不知道结果。except 是正在处理的任务。启动时、以及之后每隔
 * 一会儿检查一次：记下“提交中”之后，如果确认没有传回来，任务就会停在那里。
 */
export async function recoverInterrupted(
  db: Kysely<Database>,
  except: ReadonlySet<string> = new Set(),
): Promise<number> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'kind'])
    .where('status', '=', 'submitting')
    .execute();
  const stuck = rows.filter(({ id }) => !except.has(id));
  for (const { id, kind } of stuck) {
    if (kind === 'breakdown') {
      await concludeBreakdown(db, id, { problem: INTERRUPTED, cost: 'unknown' });
    } else {
      await markUnknown(db, id, '提交途中后台中断了');
    }
  }
  return stuck.length;
}

/** 一集只花一毛钱左右，所以不用人去查供应商，由人决定要不要重试。 */
export const INTERRUPTED = '中断了，可能已经花了一点钱';
