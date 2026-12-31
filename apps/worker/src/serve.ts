import {
  createDatabase,
  createPool,
  postgresConfigFromEnv,
  waitForDatabase,
} from '@green-fruit/db';
import {
  createDiskMediaStore,
  mediaDirectoryFromEnv,
  openEars,
  requireFfmpeg,
} from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { unsaved } from './context.ts';
import { textModelOpener } from './text-model.ts';
import { createVendors } from './vendors.ts';
import { runWorker } from './worker.ts';

/** 后台任务进程的全部：连数据库，循环处理任务，收到停止信号后等手上的做完再退出。 */
export async function serve(runtime: ModelRuntime): Promise<void> {
  /** 模拟供应商排队和生成各要多久。 */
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
  // 由 gfs 启动时，管理进程没有了也要停下，不能留在那里没有人管。通道不能让进程一直不退出。
  process.on('disconnect', requestStop);
  process.channel?.unref();
  // 终端或上级进程先退出时，输出没有地方去。不能因为写不出日志就丢掉正在等的结果。
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

  let explainedAt = 0;
  function requestStop() {
    stop.abort();
    // 同一次按键的几个信号只说明一次。
    if (waiting.count + unsaved.size === 0 || Date.now() - explainedAt < 1000) return;
    // 已经拿到结果、在等数据库的，也还算在 waiting 里。
    const asking = waiting.count - unsaved.size;
    const reasons = [
      ...(asking > 0 ? [`还有 ${asking} 个请求在等供应商的结果，拿到后会自动退出`] : []),
      ...(unsaved.size > 0
        ? [`有 ${unsaved.size} 个结果已经拿到，但数据库连不上，存好后会自动退出，请先恢复数据库`]
        : []),
    ].join('；');
    console.log(
      explainedAt === 0
        ? `正在停止。${reasons}`
        : `${reasons}。再按也不会更快。如果一定要立刻退出，请执行 kill -9 ${process.pid}，这几个任务会变成“状态不明”，要你来处理`,
    );
    explainedAt = Date.now();
  }

  // 刚启动、还没有听到这里，它就已经没有了。不是由它启动的，这一项是 undefined。
  if (process.connected === false) requestStop();

  try {
    // 启动时缺了什么就直接退出，由进程管理器重启；运行中数据库断开则等它恢复。
    await waitForDatabase(pool, {
      timeoutMs: 30_000,
      onWait: () => console.log('数据库还没有准备好，正在等它启动'),
      signal: stop.signal,
    });
    await requireFfmpeg();
    const media = await createDiskMediaStore(mediaDirectoryFromEnv());
    console.log('后台任务进程已启动');
    await runWorker(
      {
        db,
        media,
        openEars: () => openEars(),
        ...createVendors({ db, media, stepMs }, runtime),
        openTextModel: textModelOpener({ db, runtime, simulatedDelayMs: stepMs }),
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
}
