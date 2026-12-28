import { setTimeout as sleep } from 'node:timers/promises';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { sql } from 'kysely';

const CHECK_INTERVAL_MS = 30_000;

const db = createDatabase(
  createPool(postgresConfigFromEnv(), (error) => console.error('数据库连接断开', error.message)),
);
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => stop.abort());
}

try {
  // 启动时连不上就退出，由进程管理器重启；运行中断开则等它恢复。
  await sql`select 1`.execute(db);
  console.log('后台任务进程已启动');
  while (!stop.signal.aborted) {
    await sleep(CHECK_INTERVAL_MS, undefined, { signal: stop.signal }).catch(() => {});
    if (stop.signal.aborted) break;
    await sql`select 1`.execute(db).catch((error: Error) => {
      console.error('数据库暂时不可用', error.message);
    });
  }
} finally {
  await db.destroy();
}
console.log('后台任务进程已退出');
