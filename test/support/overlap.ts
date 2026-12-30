import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';

type Pool = Pick<pg.Pool, 'query'>;
const slow = new AsyncLocalStorage<Pool>();
/** 写到那一步的拿着它，另一边靠它知道可以开始了。 */
const REACHED = 7_310_452;
/** 机器再忙，另一边也该到了。比提交时等锁的 10 秒短。 */
const PATIENCE_S = 8;

/**
 * 这种写入写到一半时停住，等另一边真的被它挡住了再接着写，所以两边一定碰得上，和机器忙不忙没有关系。when 例如
 * insert on jobs。和 overlap 一起用；没有碰上就报错，不当作查过了。
 */
export async function slowly<T>(pool: Pool, when: string, act: () => Promise<T>): Promise<T> {
  // 序列不跟着事务撤销，用来记下有没有碰上过：碰上之后，再写到这里的都不停。
  await pool.query('create sequence test_met');
  await pool.query(`create function test_slow() returns trigger language plpgsql as $$
    declare
      deadline timestamptz := clock_timestamp() + interval '${PATIENCE_S} seconds';
    begin
      perform pg_advisory_xact_lock_shared(${REACHED});
      while not (select is_called from test_met) and clock_timestamp() < deadline loop
        if exists (
          select from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
        ) then
          perform nextval('test_met');
        else
          perform pg_sleep(0.02);
        end if;
      end loop;
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end $$`);
  await pool.query(
    `create trigger test_slow before ${when} for each row execute function test_slow()`,
  );
  try {
    const result = await slow.run(pool, act);
    const { rows } = await pool.query('select is_called from test_met');
    if (!rows[0].is_called) throw new Error(`另一边没有等“${when}”写完，两边没有碰上`);
    return result;
  } finally {
    await pool.query('drop function test_slow cascade; drop sequence test_met');
  }
}

/** 先开始 one，它写到 slowly 停住的那一步时，再开始 two。 */
export async function overlap<A, B>(one: () => Promise<A>, two: () => Promise<B>): Promise<[A, B]> {
  const pool = slow.getStore();
  if (!pool) throw new Error('overlap 要放在 slowly 里用');
  let isOver = false;
  const first = one().finally(() => {
    isOver = true;
  });
  // 后面还要等别的，它先出错时不算没有人接。
  first.catch(() => {});
  while (!(await hasReached(pool))) {
    if (isOver) {
      await first;
      throw new Error('先开始的那一边做完了，也没有写到要停住的那一步');
    }
    await sleep(10);
  }
  return Promise.all([first, two()]);
}

async function hasReached(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query(
    `select exists (
      select from pg_locks where locktype = 'advisory' and objid = $1
        and database = (select oid from pg_database where datname = current_database())
    ) as reached`,
    [REACHED],
  );
  return rows[0].reached;
}
