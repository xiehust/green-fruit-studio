import { createDatabase, createPool, postgresConfigFromEnv } from './connection.ts';
import { migrateToLatest } from './migrate.ts';

const db = createDatabase(createPool(postgresConfigFromEnv(), (error) => console.error(error)));
try {
  const applied = await migrateToLatest(db);
  console.log(applied.length ? `已执行迁移：${applied.join('、')}` : '数据库已是最新');
} finally {
  await db.destroy();
}
