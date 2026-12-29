import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';

/** 让这种写入多花半秒，执行期间另一边一定碰得上。when 例如 insert on jobs。 */
export async function slowly<T>(
  pool: Pick<pg.Pool, 'query'>,
  when: string,
  act: () => Promise<T>,
): Promise<T> {
  await pool.query(`create function test_slow() returns trigger language plpgsql as
    $$ begin perform pg_sleep(0.5); if tg_op = 'DELETE' then return old; end if; return new; end $$`);
  await pool.query(
    `create trigger test_slow before ${when} for each row execute function test_slow()`,
  );
  try {
    return await act();
  } finally {
    await pool.query('drop function test_slow cascade');
  }
}

/** 先开始 one，它写到一半时再开始 two。 */
export async function overlap<A, B>(one: () => Promise<A>, two: () => Promise<B>): Promise<[A, B]> {
  const first = one();
  await sleep(200);
  return Promise.all([first, two()]);
}
