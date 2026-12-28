import type { Database } from '@green-fruit/db';
import type { Kysely } from 'kysely';

/** 几次查询都看到同一个时间点的数据，读的过程中有人修改，也不会一半新一半旧。 */
export const readConsistently = <T>(
  db: Kysely<Database>,
  read: (snapshot: Kysely<Database>) => Promise<T>,
): Promise<T> =>
  db.transaction().setIsolationLevel('repeatable read').setAccessMode('read only').execute(read);
