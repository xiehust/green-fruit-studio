import type { Database } from '@green-fruit/db';
import type { JobStatus } from '@green-fruit/shared';
import type { Transaction } from 'kysely';

export interface NewEvent {
  id: string;
  workId: string;
  status: JobStatus;
  message: string;
  /** 由谁操作。后台自动产生的不传。 */
  userId?: string | undefined;
}

/** 给任务记下一步。和状态变化放在同一个事务里。 */
export const recordEvent = (trx: Transaction<Database>, event: NewEvent) =>
  recordEvents(trx, [event]);

/** 给很多任务各记一步，一次写完。 */
export async function recordEvents(trx: Transaction<Database>, events: readonly NewEvent[]) {
  if (events.length === 0) return;
  await trx
    .insertInto('job_events')
    .values(
      events.map((event) => ({
        job_id: event.id,
        work_id: event.workId,
        status: event.status,
        message: event.message,
        user_id: event.userId ?? null,
      })),
    )
    .execute();
}
