import type { Database } from '@green-fruit/db';
import { SubmissionError, submitJobs } from '@green-fruit/jobs';
import type { Kysely } from 'kysely';
import { violatesForeignKey, violatesUnique } from './database-errors.ts';
import { ApiError } from './errors.ts';

/** 这个请求编号提交过没有。重复的请求返回第一次的结果，不再核对报价。 */
export async function isSubmitted(db: Kysely<Database>, requestId: string): Promise<boolean> {
  const row = await db
    .selectFrom('jobs')
    .select('id')
    .where('request_id', '=', requestId)
    .executeTakeFirst();
  return row !== undefined;
}

/** 提交配音和视频任务，不能提交时抛出可以直接显示的原因。 */
export const submit = (...args: Parameters<typeof submitJobs>) =>
  submitJobs(...args).catch((error) => {
    if (error instanceof SubmissionError) {
      throw error.code === 'quote_changed'
        ? quoteChanged()
        : new ApiError(409, error.code, error.message);
    }
    if (violatesUnique(error, 'jobs_one_pending_speech_per_line')) throw speechPending();
    // 报价之后、写入之前，镜头或台词刚好被删掉了。
    if (violatesForeignKey(error)) throw quoteChanged();
    throw error;
  });

export const speechPending = () =>
  new ApiError(409, 'not_ready', '有台词正在生成，或状态不明还没有处理，没有提交');

export const quoteChanged = () =>
  new ApiError(
    409,
    'quote_changed',
    '内容、价格，或者还没有结果的任务刚刚变了，没有提交。请看过最新的报价再确认',
  );
