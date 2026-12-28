import { createDatabase, createPool, postgresConfigFromEnv } from './connection.ts';
import { migrateToLatest } from './migrate.ts';
import { waitForDatabase } from './wait.ts';

const pool = createPool(postgresConfigFromEnv(), (error) => console.error(error.message));
const db = createDatabase(pool);
try {
  await waitForDatabase(pool, {
    timeoutMs: Number(process.env.DB_WAIT_MS || 60_000),
    onWait: () => console.log('数据库还没有准备好，正在等它启动'),
  }).catch((error: Error) => {
    throw new Error(`连不上数据库，请确认它已经启动，.env 里的连接参数正确：${error.message}`);
  });
  const applied = await migrateToLatest(db);
  console.log(applied.length ? `已执行迁移：${applied.join('、')}` : '数据库已是最新');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
