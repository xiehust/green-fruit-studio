import { createPool } from '@green-fruit/db';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';

const { pool: admin, connection } = await createTestDatabase({ migrated: false });
afterAll(() => admin.end());

test('正在使用的连接被断开时，只有那次操作失败，进程不退出，之后能自动恢复', async () => {
  const pool = createPool(connection, () => {});
  const client = await pool.connect();
  const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  // 没有人接的错误会让整个进程退出，Vitest 会把它报告为失败。
  await admin.query('select pg_terminate_backend($1, 5000)', [rows[0]?.pid]);
  await expect(client.query('select 1')).rejects.toThrow();
  client.release(true);
  expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
  await pool.end();
});
