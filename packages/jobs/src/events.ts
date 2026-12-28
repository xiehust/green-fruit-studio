import type { Database } from '@green-fruit/db';
import type { JobStatus } from '@green-fruit/shared';
import type { Transaction } from 'kysely';

/** 给任务记下一步。和状态变化放在同一个事务里。 */
export async function recordEvent(
  trx: Transaction<Database>,
  event: {
    id: string;
    workId: string;
    status: JobStatus;
    message: string;
    /** 由谁操作。后台自动产生的不传。 */
    userId?: string | undefined;
  },
) {
  await trx
    .insertInto('job_events')
    .values({
      job_id: event.id,
      work_id: event.workId,
      status: event.status,
      message: event.message,
      user_id: event.userId ?? null,
    })
    .execute();
}
