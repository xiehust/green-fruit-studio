import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { createDiskMediaStore, mediaDirectoryFromEnv, requireFfmpeg } from '@green-fruit/media';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import { type CurrentUser, newPasswordSchema, usernameSchema } from '@green-fruit/shared';
import { createAccount } from '../../api/src/accounts.ts';
import type { Call } from '../../api/src/agent/call.ts';
import { buildApp } from '../../api/src/app.ts';
import { readPassword } from '../../api/src/cli/password.ts';
import { createSamples } from '../../api/src/samples/create.ts';
import { textModelOpener } from './text-model.ts';
import { onlyVendors } from './vendors.ts';
import { runWorker } from './worker.ts';

/** 示例里的模拟供应商快一些，不用等很久。 */
const STEP_MS = 100;
const ORIGIN = 'http://127.0.0.1';

/**
 * 在没有作品的数据库里建好两部示例作品，方便试用。走的是和网页一样的接口和后台任务，
 * 所以数据和手工做出来的完全一样。图片是预先画好的插画，视频和配音由模拟模型生成，不联网，也不花钱。
 */
async function main() {
  const { values } = parseArgs({ options: { username: { type: 'string' } } });
  const username = usernameSchema.safeParse(values.username ?? '');
  if (!username.success) {
    throw new Error(
      `${username.error.issues[0]?.message}\n用法：npm run demo:create -- --username 用户名`,
    );
  }

  const pool = createPool(postgresConfigFromEnv(), () => {});
  const db = createDatabase(pool);
  const stop = new AbortController();
  let worker: Promise<void> | undefined;
  try {
    const users = await db
      .selectFrom('users')
      .select('username')
      .execute()
      .catch((error) => {
        if (error.code === '42P01')
          throw new Error('数据库还没有建表，请先执行 npm run db:migrate');
        throw error;
      });
    // 先检查，再做任何改动。
    const existing = await db
      .selectFrom('works')
      .select('id')
      .where('deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    if (existing) {
      throw new Error(
        '数据库里已经有作品，为了不混在一起，没有写入任何内容。\n如果是上次建到一半中断了，或者想重新开始，请照 docs/development.md 的“想清空重来时”做，再执行一次',
      );
    }
    const exists = users.some((user) => user.username === username.data);
    if (!exists && users.length > 0) {
      throw new Error(`没有用户 ${username.data}。请用已有的管理员账号`);
    }
    await requireFfmpeg();
    const media = await createDiskMediaStore(mediaDirectoryFromEnv());

    if (!exists) console.log(`会新建管理员 ${username.data}，请设置密码`);
    const password = await readPassword({ repeat: !exists });
    if (!exists) {
      const checked = newPasswordSchema.safeParse(password);
      if (!checked.success) throw new Error(checked.error.issues[0]?.message);
      await createAccount(db, { username: username.data, password, role: 'admin' });
    }

    const app = await buildApp({
      pool,
      media,
      webRoot: '/nonexistent',
      config: {
        sessionSecret: randomBytes(32).toString('hex'),
        appOrigin: ORIGIN,
        trustedProxies: [],
        needsSignIn: true,
        models: modelRuntimeFromEnv({}),
        hasAgentDoor: false,
      },
      logStream: { write: () => {} },
    });
    const call = await signIn(app, username.data, password);
    const vendor = { db, media, stepMs: STEP_MS };
    worker = runWorker(
      {
        db,
        media,
        openVideo: onlyVendors(createSimulatedVideoVendor(vendor)),
        openImage: async () => ({ problem: '示例作品不出图' }),
        openMusic: async () => ({ problem: '示例作品不出歌' }),
        openSpeech: async () => createSimulatedSpeechVendor(vendor),
        retryMs: STEP_MS,
        openTextModel: textModelOpener({
          db,
          runtime: modelRuntimeFromEnv({}),
          simulatedDelayMs: STEP_MS,
        }),
      },
      pool,
      stop.signal,
      100,
    );
    console.log('正在建两部示例作品，大约半分钟');
    await (await createSamples(call)).filling;
    await call('DELETE', '/api/session');
    await app.close();
    console.log(`示例作品已建好。启动后用 ${username.data} 登录，就能在作品列表里看到`);
  } finally {
    stop.abort();
    await worker;
    await db.destroy();
  }
}

/** 像浏览器一样登录并发请求，不占用端口。 */
async function signIn(
  app: Awaited<ReturnType<typeof buildApp>>,
  username: string,
  password: string,
): Promise<Call> {
  let cookie = '';
  const call = async (method: Parameters<Call>[0], url: string, body?: object) => {
    const isFile = Buffer.isBuffer(body);
    const response = await app.inject({
      method,
      url,
      headers: {
        host: new URL(ORIGIN).host,
        origin: ORIGIN,
        cookie,
        ...(isFile ? { 'content-type': 'application/octet-stream' } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
    const [session] = response.cookies;
    if (session) cookie = `${session.name}=${session.value}`;
    if (response.statusCode >= 400) throw new Error(response.json().message);
    return response.body ? response.json() : undefined;
  };
  const user: CurrentUser = await call('POST', '/api/session', { username, password });
  if (user.role !== 'admin') throw new Error('要用管理员账号，因为示例要设置预算上限');
  return call as Call;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
