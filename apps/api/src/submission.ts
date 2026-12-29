import type { Database } from '@green-fruit/db';
import { type NewJob, SubmissionError, submitJobs } from '@green-fruit/jobs';
import { type Kysely, sql, type Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { violatesForeignKey, violatesUnique } from './database-errors.ts';
import { ApiError } from './errors.ts';

/**
 * 同一个请求编号只提交一次，重复的请求返回第一次的结果。返回是不是这一次交的。
 *
 * send 报价、核对再提交，不能提交时抛出 ApiError。几乎同时到的两次，第一次可能在第二次报价之前刚好写完，
 * 第二次就会以为内容变了，所以没交成时再查一遍，不把已经交了的说成没有提交。
 */
export async function submitOnce(
  db: Kysely<Database>,
  requestId: string,
  send: () => Promise<void>,
): Promise<boolean> {
  if (await isSubmitted(db, requestId)) return false;
  try {
    await send();
    return true;
  } catch (error) {
    if (error instanceof ApiError && (await isSubmitted(db, requestId))) return false;
    throw error;
  }
}

async function isSubmitted(db: Kysely<Database>, requestId: string): Promise<boolean> {
  const row = await db
    .selectFrom('jobs')
    .select('id')
    .where('request_id', '=', requestId)
    .executeTakeFirst();
  return row !== undefined;
}

/** 预算不够，或者刚刚变了，说成可以直接显示的原因。别的错误照样抛出。 */
export function explainRefusal(error: unknown): never {
  if (!(error instanceof SubmissionError)) throw error;
  throw error.code === 'quote_changed'
    ? quoteChanged()
    : new ApiError(409, error.code, error.message);
}

/**
 * 提交配音和视频任务，不能提交时抛出可以直接显示的原因。
 *
 * recheck 照提交时的办法再报一次价，返回指纹还一样不一样。调用它之前，先锁住这几段的内容：正在保存的，等它
 * 存完再看；之后才来保存的，等这一次提交完。
 */
export const submit = (
  db: Kysely<Database>,
  { recheck, ...input }: Parameters<typeof submitJobs>[1],
) =>
  submitJobs(db, {
    ...input,
    ...(recheck && {
      recheck: async (trx) => {
        await lockContent(trx, input.jobs);
        return recheck(trx);
      },
    }),
  }).catch((error) => {
    if (error instanceof SubmissionError) explainRefusal(error);
    if (violatesUnique(error, 'jobs_one_pending_speech_per_line')) throw speechPending();
    // 报价之后、写入之前，镜头或台词刚好被删掉了。
    if (violatesForeignKey(error)) throw quoteChanged();
    throw error;
  });

/**
 * 锁住这些任务要拍的镜头，和它们所在的段、场、集。先后和 lockEpisode 一样（作品已经由 submitJobs 锁住），
 * 不然会互相等。只挡住修改，不挡别的读和提交。
 */
async function lockContent(trx: Transaction<Database>, jobs: readonly NewJob[]) {
  const ids = jobs.flatMap((job) => ('shotId' in job ? job.shotId : []));
  const { rows } = await sql<{
    id: string;
    segment_id: string;
    scene_id: string;
    episode_id: string;
  }>`
    select shots.id, shots.segment_id, shots.scene_id, scenes.episode_id
    from shots join scenes on scenes.id = shots.scene_id
    where shots.segment_id in (select segment_id from shots where id = ${anyOf(ids)})`.execute(trx);
  for (const [table, own] of [
    ['episodes', rows.map((row) => row.episode_id)],
    ['scenes', rows.map((row) => row.scene_id)],
    ['segments', rows.map((row) => row.segment_id)],
    ['shots', rows.map((row) => row.id)],
  ] as const) {
    await trx
      .selectFrom(table)
      .select('id')
      .where('id', '=', anyOf([...new Set(own)]))
      .orderBy('id')
      .forShare()
      .execute();
  }
}

export const speechPending = () =>
  new ApiError(409, 'not_ready', '有台词正在生成，或状态不明还没有处理，没有提交');

export const quoteChanged = () =>
  new ApiError(
    409,
    'quote_changed',
    '内容、价格，或者还没有结果的任务刚刚变了，没有提交。请看过最新的报价再确认',
  );
