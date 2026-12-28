import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { createDiskMediaStore, mediaDirectoryFromEnv, requireFfmpeg } from '@green-fruit/media';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import { sql } from 'kysely';
import { runWorker } from './worker.ts';

/** 模拟厂商排队和生成各要多久。 */
const stepMs = Number(process.env.SIMULATED_STEP_MS || 3000);
if (!(stepMs > 0)) throw new Error('SIMULATED_STEP_MS 必须是大于 0 的毫秒数');

const pool = createPool(postgresConfigFromEnv(), (error) =>
  console.error('数据库连接断开', error.message),
);
const db = createDatabase(pool);
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => stop.abort());
}

try {
  // 启动时缺了什么就直接退出，由进程管理器重启；运行中数据库断开则等它恢复。
  await sql`select 1`.execute(db);
  await requireFfmpeg();
  const media = await createDiskMediaStore(mediaDirectoryFromEnv());
  console.log('后台任务进程已启动');
  const vendor = { db, media, stepMs };
  await runWorker(
    {
      db,
      media,
      video: createSimulatedVideoVendor(vendor),
      speech: createSimulatedSpeechVendor(vendor),
    },
    pool,
    stop.signal,
    Math.min(500, stepMs),
  );
} finally {
  await db.destroy();
}
console.log('后台任务进程已退出');
