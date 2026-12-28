import type { Database } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';

/** 正在工作的后台任务进程拿着的数据库锁。任意一个固定的数，所有进程用同一个。 */
export const WORKER_LOCK = 4_100_001;

/** 有没有后台任务进程在工作。看的是锁，进程死掉时数据库会自动放开。 */
export async function isWorkerRunning(db: Kysely<Database>): Promise<boolean> {
  const { rows } = await sql<{ running: boolean }>`
    select exists (
      select from pg_locks
      where locktype = 'advisory' and granted and classid = 0 and objid = ${WORKER_LOCK}
        and database = (select oid from pg_database where datname = current_database())
    ) as running`.execute(db);
  return rows[0]?.running ?? false;
}
