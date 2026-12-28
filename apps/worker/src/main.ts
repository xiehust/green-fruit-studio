import {
  createDatabase,
  createPool,
  postgresConfigFromEnv,
  waitForDatabase,
} from '@green-fruit/db';
import { createDiskMediaStore, mediaDirectoryFromEnv, requireFfmpeg } from '@green-fruit/media';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import { runWorker } from './worker.ts';

/** 模拟厂商排队和生成各要多久。 */
const stepMs = Number(process.env.SIMULATED_STEP_MS || 3000);
if (!(stepMs > 0)) throw new Error('SIMULATED_STEP_MS 必须是大于 0 的毫秒数');

const pool = createPool(postgresConfigFromEnv(), (error) =>
  console.error('数据库连接断开', error.message),
);
const db = createDatabase(pool);
const stop = new AbortController();
const waiting = { count: 0 };
// 按一次 Ctrl+C，终端、npm 和 concurrently 会各发一次信号，所以要一直接住，不能只接第一次。
// 关掉终端（SIGHUP）也一样。
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, requestStop);
// 终端或上级进程先退出时，输出没有地方去。不能因为写不出日志就丢掉正在等的结果。
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

let explainedAt = 0;
function requestStop() {
  stop.abort();
  // 同一次按键的几个信号只说明一次。
  if (waiting.count === 0 || Date.now() - explainedAt < 1000) return;
  console.log(
    explainedAt === 0
      ? `正在停止。还有 ${waiting.count} 个请求在等厂商的结果，拿到后会自动退出`
      : `还在等 ${waiting.count} 个请求的结果，再按也不会更快。如果一定要立刻退出，请执行 kill -9 ${process.pid}，这几个任务会变成“状态不明”，要你来处理`,
  );
  explainedAt = Date.now();
}

try {
  // 启动时缺了什么就直接退出，由进程管理器重启；运行中数据库断开则等它恢复。
  await waitForDatabase(pool, {
    timeoutMs: 30_000,
    onWait: () => console.log('数据库还没有准备好，正在等它启动'),
  });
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
    waiting,
  );
} finally {
  await db.destroy();
}
console.log('后台任务进程已退出');
