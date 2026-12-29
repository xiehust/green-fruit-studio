import { fileURLToPath } from 'node:url';
import { createPool, waitForDatabase } from '@green-fruit/db';
import { createDiskMediaStore } from '@green-fruit/media';
import { buildApp } from './app.ts';
import type { loadConfig } from './config.ts';

/** 按配置启动接口服务，收到停止信号时收尾。 */
export async function serve(config: ReturnType<typeof loadConfig>) {
  const pool = createPool(config.postgres, (error) => {
    console.error('数据库连接断开', error.message);
  });
  const app = await buildApp({
    pool,
    media: await createDiskMediaStore(config.mediaDirectory),
    config: config.app,
    webRoot: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  });

  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await app.close();
      await pool.end();
    });
  }

  // 刚启动数据库就启动服务时，等它准备好。
  await waitForDatabase(pool, {
    timeoutMs: 30_000,
    onWait: () => console.log('数据库还没有准备好，正在等它启动'),
  });
  await app.listen({ host: config.host, port: config.port });
}
