import { sql } from 'kysely';
import { afterEach, expect, inject, test } from 'vitest';
import { setBackendsFrozen } from '../../../test/support/postgres.ts';
import { startStudio } from '../../../test/support/studio.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test('已有的连接都不再有回应时，健康检查会丢掉它们，随后自动恢复', async () => {
  const studio = await startStudio();
  cleanups.push(() => studio.stop());
  // 占满连接池，再让这些连接全部卡住。
  await Promise.all(Array.from({ length: 10 }, () => sql`select pg_sleep(0.2)`.execute(studio.db)));
  const { rows } = await sql<{ pid: number }>`
    select pid from pg_stat_activity where datname = current_database()`.execute(studio.db);
  const pids = rows.map((row) => row.pid);
  expect(pids).toHaveLength(10);
  const { container } = inject('postgres');
  await setBackendsFrozen(container, pids, true);
  cleanups.push(() => setBackendsFrozen(container, pids, false));

  const check = async () => (await studio.app.inject('/api/health')).statusCode;
  const start = performance.now();
  expect(await Promise.all(pids.map(check))).toEqual(pids.map(() => 503));
  expect(performance.now() - start).toBeLessThan(4000);
  await expect.poll(check, { timeout: 5000 }).toBe(200);
});
