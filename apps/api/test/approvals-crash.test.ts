import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type { Approval, Provider } from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { freePort } from '../../../test/support/ports.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { settingsClient } from './support.ts';

/** 接口服务是真的进程，在批准的每一步强行结束它；后台也是真的，数得清假的供应商一共收到几次。 */
vi.setConfig({ testTimeout: 60_000 });
const KEY = 'sk-sand-very-secret-7f3a';
const SECRETS_KEY = 'ab'.repeat(32);
/** 测试拿着这把锁，正在批准的就停在那一步。 */
const PAUSE = 777_001;
let fake: SandAi;
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof settingsClient>;
/** 中途失败时也要放开，不然数据库关不掉。 */
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  fake.reset();
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY });
  studio = await startStudio({ config: { models } });
  owner = await studio.signedIn('owner', 'admin');
  me = settingsClient(owner);
  await me.post<Provider>('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'Sand.ai', protocol: 'sand_ai' },
    ...{ auth: 'bearer', key: KEY },
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  await studio.stop();
});

/** 真的接口服务，用主人已经登录的会话。 */
async function startServer() {
  const server = spawn(process.execPath, ['apps/api/src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(studio.connection),
      ...fake.env,
      SECRETS_KEY,
      PORT: String(await freePort()),
      SESSION_SECRET: 's'.repeat(32),
      MEDIA_DIR: studio.mediaDirectory,
    },
  });
  const exited = once(server, 'close');
  cleanups.push(() => server.kill('SIGKILL'));
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    server.stdout.on('data', (chunk) => {
      output += chunk;
      const found = /Server listening at (http:[^"\s]+)/.exec(output)?.[1];
      if (found) resolve(found);
    });
    void exited.then(() => reject(new Error(`没有启动：${output}`)));
  });
  const cookie = [...owner.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  return {
    approve: ({ id, fingerprint }: Approval) =>
      fetch(`${url}/api/approvals/${id}/approve`, {
        method: 'POST',
        headers: { cookie, origin: url, 'content-type': 'application/json' },
        body: JSON.stringify({ fingerprint }),
      }),
    kill: async () => {
      server.kill('SIGKILL');
      await exited;
    },
  };
}

async function propose(): Promise<Approval> {
  const { shot } = await me.newReadyShot();
  const agent = await connectAgent(studio);
  const { data } = await agent.use('generate', {
    ...{ scope: { kind: 'segments', ids: [shot.segment.id] }, owner_words: '用真的做' },
    ...{ videoModel: 'magi-2', mode: 'realtime' },
  });
  return read(data.approvalId);
}
const read = async (id: string): Promise<Approval> =>
  (await me.send('GET', `/api/approvals/${id}`)).json();
const jobCount = async () => (await studio.db.selectFrom('jobs').select('id').execute()).length;

/** 后台做完之后，假的供应商一共收到几次。 */
async function expectBoughtOnce() {
  const worker = await startWorker(studio, { env: { ...fake.env, SECRETS_KEY } });
  try {
    await expect
      .poll(() => studio.db.selectFrom('jobs').select('status').execute(), { timeout: 30_000 })
      .toEqual([{ status: 'succeeded' }]);
  } finally {
    await worker.stop();
  }
  expect(fake.generations.size).toBe(1);
}

test.for([
  ['正在建任务', 'insert on jobs'],
  ['任务都建好了，还没有记下批准', 'update on agent_approvals'],
])('批准到一半被强行结束，%s：什么都没有提交，再点一次只提交一次', async ([, when]) => {
  const approval = await propose();
  await studio.pool.query(`create function test_pause() returns trigger language plpgsql as
    $$ begin perform pg_advisory_xact_lock(${PAUSE}); return new; end $$;
    create trigger test_pause before ${when} for each row execute function test_pause()`);
  const holder = await studio.pool.connect();
  let isHeld = true;
  const release = () => {
    // 断开连接，锁也就放开了。
    if (isHeld) holder.release(true);
    isHeld = false;
  };
  cleanups.push(release);
  await holder.query(`select pg_advisory_lock(${PAUSE})`);
  const server = await startServer();
  const answer = server.approve(approval).then(
    ({ status }) => status,
    () => 'lost',
  );
  const waiting = async () =>
    (
      await studio.pool.query(
        `select from pg_locks where locktype = 'advisory' and objid = ${PAUSE} and not granted`,
      )
    ).rowCount;
  await expect.poll(waiting, { timeout: 20_000 }).toBe(1);
  await server.kill();
  expect(await answer).toBe('lost');
  release();
  await studio.pool.query('drop function test_pause cascade');
  expect((await read(approval.id)).status).toBe('pending');
  expect(await jobCount()).toBe(0);

  const again = await startServer();
  expect((await again.approve(approval)).status).toBe(200);
  await again.kill();
  expect(await jobCount()).toBe(1);
  await expectBoughtOnce();
});

test('提交了、还没来得及回答就被强行结束：再点一次说明已经批准，不会再提交', async () => {
  const approval = await propose();
  const server = await startServer();
  const answer = server.approve(approval).catch(() => null);
  await expect
    .poll(async () => (await read(approval.id)).status, { timeout: 20_000, interval: 5 })
    .toBe('approved');
  await server.kill();
  await answer;
  const again = await startServer();
  const response = await again.approve(approval);
  expect(await response.json()).toMatchObject({ status: 'approved', jobs: [expect.anything()] });
  await again.kill();
  await expectBoughtOnce();
});
