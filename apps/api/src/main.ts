import { fileURLToPath } from 'node:url';
import { createPool } from '@green-fruit/db';
import { createDiskMediaStore } from '@green-fruit/media';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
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

await pool.query('select 1');
await app.listen({ host: config.host, port: config.port });
