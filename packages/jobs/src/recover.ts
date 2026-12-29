import type { Database } from '@green-fruit/db';
import {
  addCents,
  BREAKDOWN_REQUESTS_MAX,
  type BreakdownInput,
  checkImagePrompt,
  estimateUsage,
  type ImagePromptInput,
  isBetterAnswer,
  type ReadAnswer,
  readAnswer,
  textCents,
} from '@green-fruit/models';
import { readSource, shotsOf, type TextTokens } from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import {
  failBreakdown,
  finishBreakdown,
  finishImagePrompt,
  markUnknown,
  postponeRecovery,
} from './transitions.ts';

/** 发出了、但没有留下回答的那一次请求。 */
export interface UnansweredRequest {
  problem: string;
  /** false：确定没有执行，没有花钱。true：不知道，按预计的记。 */
  mayCost: boolean;
}

/** 一集只花一毛钱左右，所以不用人去查供应商，由人决定要不要重试。 */
export const INTERRUPTED = '中断了，可能已经花了一点钱';

const readAnswers = (db: Kysely<Database>, jobId: string) =>
  db
    .selectFrom('job_answers')
    .select(['number', 'value', 'problems', 'failure', 'usage'])
    .where('job_id', '=', jobId)
    .orderBy('number')
    .execute();
type StoredAnswer = Awaited<ReturnType<typeof readAnswers>>[number];

/**
 * 拆分任务结束：从已经存下的回答里选最好的一次建成拆分稿；一次能用的都没有，就标为失败。
 * 正常做完、最后一次请求出错、后台中断之后重启，都走这里，所以付过钱的回答不会白费。
 *
 * unanswered 是最后那一次没有留下回答的请求，没有就是 null。
 */
export async function concludeBreakdown(
  db: Kysely<Database>,
  jobId: string,
  unanswered: UnansweredRequest | null,
): Promise<boolean> {
  const job = await db
    .selectFrom('jobs')
    .select(['id', 'input', 'usage', 'created_by', 'script_episode_id'])
    .where('id', '=', jobId)
    .executeTakeFirstOrThrow();
  const input = job.input as BreakdownInput;
  const answers = await readAnswers(db, jobId);
  const best = chooseAnswer(input, answers);

  const wasRun = answers.length > 0 || unanswered?.mayCost === true;
  const cents = wasRun ? costOf(input, answers, unanswered) : null;
  const spent = describeUsage(input, job.usage as TextTokens | null, answers);
  const problem = unanswered?.problem ?? answers.at(-1)?.failure ?? null;

  if (best && shotsOf(best.content).length > 0) {
    const { content } = best;
    const counts = `拆成 ${content.scenes.length} 场、${shotsOf(content).length} 个镜头`;
    const which = problem ? `用的是已经收到的回答，因为后来${problem}。` : '';
    return finishBreakdown(
      db,
      {
        id: job.id,
        createdBy: job.created_by,
        scriptEpisodeId: job.script_episode_id ?? '',
        only: input.only ?? null,
      },
      best,
      cents ?? 0,
      `${counts}。${which}${spent}`,
    );
  }
  const nothing = '模型的回答里没有能用的镜头。可以重试，或者换一个模型';
  return failBreakdown(db, job.id, problem ?? nothing, cents);
}

/**
 * 整理图片提示词的任务结束。回答已经存下；读不出能用的就标为失败，由主人决定要不要再来。
 * 正常做完、出错和后台中断之后重启，都走这里。
 */
export async function concludeImagePrompt(
  db: Kysely<Database>,
  jobId: string,
  unanswered: UnansweredRequest | null,
): Promise<boolean> {
  const row = await db
    .selectFrom('jobs')
    .select(['input', 'usage'])
    .where('id', '=', jobId)
    .executeTakeFirstOrThrow();
  const input = row.input as ImagePromptInput;
  const answers = await readAnswers(db, jobId);
  // 太长时会请它缩短一次，所以看最后一次的。
  const answer = answers.at(-1);
  const wasRun = answer !== undefined || unanswered?.mayCost === true;
  const cents = wasRun ? costOf(input, answers, unanswered) : null;
  if (!answer) return failBreakdown(db, jobId, unanswered?.problem ?? INTERRUPTED, cents);
  if (answer.value === null) {
    return failBreakdown(db, jobId, answer.failure ?? '模型没有按要求的格式回答', cents);
  }
  const written = checkImagePrompt(input, JSON.parse(answer.value));
  if ('problem' in written) return failBreakdown(db, jobId, written.problem, cents);
  const spent = describeUsage(input, row.usage as TextTokens | null, answers);
  return finishImagePrompt(db, jobId, written, cents ?? 0, `整理好了。${spent}`);
}

function chooseAnswer(input: BreakdownInput, answers: StoredAnswer[]): ReadAnswer | null {
  const source = readSource(input.paragraphs);
  return answers.reduce<ReadAnswer | null>((chosen, { number, value }) => {
    if (value === null) return chosen;
    try {
      const next = readAnswer(source, input.title, JSON.parse(value));
      return !chosen || isBetterAnswer(next, chosen) ? next : chosen;
    } catch (error) {
      // 只放弃这一次，不能让整个任务停在“拆分中”。
      console.error(`第 ${number} 次回答核对不了，没有采用`, error);
      return chosen;
    }
  }, null);
}

/** 逐次计算：有用量的按用量，没有给的按一次预计。没有留下回答的那一次，可能花了钱也按预计。 */
function costOf(
  { price, request }: Pick<BreakdownInput, 'price' | 'request'>,
  answers: StoredAnswer[],
  unanswered: UnansweredRequest | null,
): number {
  const estimate = textCents(price, estimateUsage(request));
  return addCents([
    ...answers.map(({ usage }) => (usage ? textCents(price, usage as TextTokens) : estimate)),
    ...(unanswered?.mayCost ? [estimate] : []),
  ]);
}

function describeUsage(
  { price }: Pick<BreakdownInput, 'price'>,
  usage: TextTokens | null,
  answers: StoredAnswer[],
): string {
  const without = answers.filter((answer) => answer.usage === null).length;
  const estimated = price ? '，按预计的记' : '';
  const count = usage
    ? `用量：输入 ${usage.inputTokens}，输出 ${usage.outputTokens}${without > 0 ? `；另有 ${without} 次供应商没有给能用的用量${estimated}` : ''}`
    : `供应商没有给能用的用量${estimated}`;
  return price ? count : `${count}。没有填单价，只记用量`;
}

/** 已经问完了，所以没有别的请求还不知道结果：不能再问的、全部合格的、问满次数的。 */
const isLastAnswer = ({ number, problems, failure }: StoredAnswer) =>
  failure !== null || problems.length === 0 || number >= BREAKDOWN_REQUESTS_MAX;

/**
 * 停在“提交中”、却没有人在处理的，都不知道结果。except 是正在处理的任务。启动时、以及之后每隔
 * 一会儿检查一次：记下“提交中”之后，如果确认没有传回来，任务就会停在那里。
 *
 * 逐个处理：有一个出错就接着处理下一个，不能让它挡住别的任务。出错的过一会儿再试，次数记在任务上，
 * 重启之后接着数；拆分任务试满次数就结束，否则那一集一直不能重新拆。返回处理好了几个。
 */
export async function recoverInterrupted(
  db: Kysely<Database>,
  except: ReadonlySet<string> = new Set(),
): Promise<number> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'kind', 'estimated_cents'])
    .where('status', '=', 'submitting')
    // 供应商保证重复提交只算一次、还能放心再交的不算，后台会接着交。
    .where((eb) =>
      eb.or([eb('resubmit_until', 'is', null), eb('resubmit_until', '<=', eb.fn<Date>('now'))]),
    )
    // 只有这里试过、没有成功的才要等。
    .where((eb) => eb.or([eb('attempts', '=', 0), eb('next_attempt_at', '<=', eb.fn<Date>('now'))]))
    .execute();
  let recovered = 0;
  for (const job of rows.filter(({ id }) => !except.has(id))) {
    try {
      await recover(db, job);
      recovered += 1;
    } catch (error) {
      await retryLater(db, job, error).catch((problem) =>
        console.error(`任务 ${job.id} 上次中断了，现在处理不了，也记不下来`, problem),
      );
    }
  }
  return recovered;
}

type InterruptedJob = Pick<Selectable<Database['jobs']>, 'id' | 'kind' | 'estimated_cents'>;

async function recover(db: Kysely<Database>, { id, kind }: InterruptedJob) {
  if (kind === 'image_prompt') {
    const [first, second] = await readAnswers(db, id);
    const mayBeAsking = !first || (!second && (await isTooLong(db, id, first)));
    await concludeImagePrompt(db, id, mayBeAsking ? { problem: INTERRUPTED, mayCost: true } : null);
    return;
  }
  if (kind !== 'breakdown') {
    await markUnknown(db, id, '提交途中后台中断了');
    return;
  }
  const last = (await readAnswers(db, id)).at(-1);
  const isDone = last !== undefined && isLastAnswer(last);
  await concludeBreakdown(db, id, isDone ? null : { problem: INTERRUPTED, mayCost: true });
}

/** 第一次写得太长，中断时可能正在请它缩短，那一次也可能扣了费。 */
async function isTooLong(db: Kysely<Database>, id: string, { value, failure }: StoredAnswer) {
  if (value === null || failure !== null) return false;
  const { input } = await db
    .selectFrom('jobs')
    .select('input')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const written = checkImagePrompt(input as ImagePromptInput, JSON.parse(value));
  return 'tooLong' in written && written.tooLong !== undefined;
}

/** 隔 6.5 秒试一次，一共 20 次，所以至少过了两分钟才放弃。 */
export const RECOVER_ATTEMPTS_MAX = 20;
const RECOVER_RETRY_MS = 6500;

/** 只在第一次出错和放弃时记日志，不每次都重复。 */
async function retryLater(db: Kysely<Database>, job: InterruptedJob, error: unknown) {
  const attempts = await postponeRecovery(db, job.id, RECOVER_RETRY_MS);
  if (attempts === 1) {
    console.error(`任务 ${job.id} 上次中断了，但是处理不了，之后再试`, error);
  }
  // 这两种都没有“状态不明”，试满了就结束，免得一直挡住再来一次。
  const canEnd = job.kind === 'breakdown' || job.kind === 'image_prompt';
  if (!canEnd || attempts === null || attempts < RECOVER_ATTEMPTS_MAX) return;
  // 算不出实际花了多少，所以按预计的记。
  const [what, again] =
    job.kind === 'breakdown' ? ['这次拆分', '重新拆'] : ['这次整理', '再整理一次'];
  const problem = `程序没能处理好${what}，试了 ${attempts} 次，已经结束。花费按预计的记，收到过的回答都还留着。可以${again}`;
  await failBreakdown(db, job.id, problem, job.estimated_cents);
  console.error(`任务 ${job.id} 试了 ${attempts} 次都处理不了，已经标为失败`, error);
}
