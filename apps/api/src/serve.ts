import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createPool, waitForDatabase } from '@green-fruit/db';
import { createDiskMediaStore } from '@green-fruit/media';
import { openDoor } from './agent/door.ts';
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

  // 启动到一半也可能收到停止信号，例如刚启动就按 Ctrl+C。所以这里只记下来，等手上这一步做完再关：
  // 如果在开始监听的途中就关，监听仍然会成功，进程就再也不会退出。
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => stop.abort());
  // 由 gfs 启动时，管理进程没有了也要停下，不能留在那里没有人管。通道不能让进程一直不退出。
  process.on('disconnect', () => stop.abort());
  process.channel?.unref();
  // 刚启动、还没有听到这里，它就已经没有了。不是由它启动的，这一项是 undefined。
  if (process.connected === false) stop.abort();

  // 刚启动数据库就启动服务时，等它准备好。
  await waitForDatabase(pool, {
    timeoutMs: 30_000,
    onWait: () => console.log('数据库还没有准备好，正在等它启动'),
    signal: stop.signal,
  });
  let door: Awaited<ReturnType<typeof openDoor>> | null = null;
  if (!stop.signal.aborted) {
    await app.listen({ host: config.host, port: config.port });
    if (config.agentSocket) {
      // 打不开时网页照常能用，只是 agent 连不上，原因写在日志里。
      door = await openDoor({
        path: config.agentSocket,
        agent: app.agentService,
        log: app.log,
      }).catch((error) => {
        app.log.error({ err: error }, '没有打开给 agent 用的门');
        return null;
      });
    }
    // 告诉管理进程，这个端口上回答的真的是我们。不是由它启动的没有这个办法。
    process.send?.('listening');
  }
  if (!stop.signal.aborted) await once(stop.signal, 'abort');
  await door?.close();
  await app.close();
  await pool.end();
}
