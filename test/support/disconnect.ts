import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import type { Studio } from './studio.ts';

/** 和数据库连接池的 10 个连接比，留出锁表和查询用的。 */
const TOGETHER_MAX = 8;

/**
 * 一起上传 count 份，都停在读 table 这一步时断开，等服务器知道断开了，再让它接着做。
 * 用来检查这之后才登记的清理，会不会因为错过了断开就不做。先要 app.listen。
 */
export async function leaveWhileReading(
  studio: Studio,
  {
    table,
    count,
    path,
    cookies,
    body,
  }: {
    table: string;
    count: number;
    path: () => string;
    cookies: ReadonlyMap<string, string>;
    body: Buffer;
  },
) {
  const { port } = studio.app.server.address() as AddressInfo;
  const connections = promisify(studio.app.server.getConnections.bind(studio.app.server));
  const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  const lock = await studio.pool.connect();
  try {
    for (let left = count; left > 0; left -= TOGETHER_MAX) {
      const together = Math.min(left, TOGETHER_MAX);
      await lock.query('begin');
      await lock.query(`lock table ${table} in access exclusive mode`);
      // 前面的测试可能还留着空闲的连接。
      const before = await connections();
      const uploads = Array.from({ length: together }, () => {
        const upload = request({
          ...{ host: '127.0.0.1', port, method: 'POST', agent: false, path: path() },
          headers: {
            origin: `http://127.0.0.1:${port}`,
            cookie,
            'content-type': 'application/octet-stream',
          },
        });
        upload.on('error', () => {});
        upload.end(body);
        return upload;
      });
      const waiting = async () => {
        const { rows } = await lock.query(
          `select count(*)::int as count from pg_locks where not granted
             and relation = $1::regclass
             and database = (select oid from pg_database where datname = current_database())`,
          [table],
        );
        return rows[0].count;
      };
      await expect.poll(waiting, { timeout: 10_000 }).toBe(together);
      const closed = uploads.map(
        (upload) => new Promise<void>((resolve) => upload.once('close', resolve)),
      );
      for (const upload of uploads) upload.destroy();
      await Promise.all(closed);
      await expect.poll(() => connections(), { timeout: 10_000 }).toBeLessThanOrEqual(before);
      await lock.query('rollback');
    }
  } finally {
    await lock.query('rollback');
    lock.release();
  }
}
