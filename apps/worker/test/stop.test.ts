import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Job } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PASSWORD } from '../../../test/support/password.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from '../../api/test/support.ts';

vi.setConfig({ testTimeout: 90_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

async function freePort(): Promise<string> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  return String(port);
}

/** 像在终端里一样启动：全部进程在同一组，按 Ctrl+C 时每个进程都会收到信号。 */
async function startServices(script: 'start' | 'dev', stepMs: number) {
  const webPort = await freePort();
  const child = spawn('npm', script === 'start' ? ['start'] : ['run', 'dev'], {
    detached: true,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...postgresEnv(studio.connection),
      SESSION_SECRET: 's'.repeat(32),
      PORT: await freePort(),
      WEB_PORT: webPort,
      MEDIA_DIR: studio.mediaDirectory,
      SIMULATED_STEP_MS: String(stepMs),
    },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk;
    });
  }
  const group = -(child.pid as number);
  return {
    webOrigin: `http://127.0.0.1:${webPort}`,
    output: () => output,
    pressCtrlC: () => process.kill(group, 'SIGINT'),
    /** 整组进程都退出了。 */
    stopped: async () => {
      try {
        process.kill(group, 0);
        return false;
      } catch {
        return true;
      }
    },
    forceStop: () => {
      try {
        process.kill(group, 'SIGKILL');
      } catch {}
    },
  };
}

/** 开发时网页和接口不在同一个端口，由 Vite 转过去。从网页登录要能通过来源检查，别的网站不行。 */
async function signInThrough(origin: string) {
  const signIn = (from: string) =>
    fetch(`${origin}/api/session`, {
      method: 'POST',
      headers: { origin: from, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: PASSWORD }),
    }).then(
      (response) => response.status,
      () => 0,
    );
  await expect.poll(() => signIn(origin), { timeout: 30_000 }).toBe(200);
  expect(await signIn('http://example.com')).toBe(403);
}

test.each([
  ['start', 1],
  ['start', 3],
  ['dev', 1],
  ['dev', 3],
] as const)(
  'npm run %s 时按 %d 次 Ctrl+C：等到供应商的结果再退出，不会变成状态不明',
  async (script, presses) => {
    const { shot } = await me.newReadyShot({ texts: ['好。'] });
    const services = await startServices(script, 10_000);
    try {
      await expect.poll(services.output, { timeout: 30_000 }).toMatch(/开始处理任务|another Vite/);
      // Vite 不允许同一个目录里开两个。
      expect(services.output(), '请先关掉这个目录里正在运行的 npm run dev').not.toContain(
        'another Vite',
      );
      if (script === 'dev') await signInThrough(services.webOrigin);
      const [job] = (await me.speak(shot.id)).jobs as [Job];
      // 已经发给供应商，正在等回答。
      await expect
        .poll(
          async () =>
            (await studio.db.selectFrom('simulated_requests').selectAll().execute()).length,
          { timeout: 15_000 },
        )
        .toBe(1);
      for (let count = 0; count < presses; count += 1) {
        services.pressCtrlC();
        await sleep(1100);
      }
      // 说明在等什么；再按时，说明怎样立刻退出、后果是什么。
      expect(services.output()).toContain('还有 1 个请求在等供应商的结果');
      if (presses > 1) expect(services.output()).toMatch(/kill -9 \d+，这几个任务会变成“状态不明”/);
      await expect.poll(services.stopped, { timeout: 30_000 }).toBe(true);
      const done = await me.readJob(job.id);
      expect([done.status, done.costState]).toEqual(['succeeded', 'settled']);
    } finally {
      services.forceStop();
    }
  },
);

test('拿到结果却连不上数据库时停止：说明在等数据库，恢复后存好再退出', async () => {
  const { shot } = await me.newReadyShot({ texts: ['好。'] });
  const services = await startServices('start', 1000);
  const { pool } = studio;
  try {
    await expect.poll(services.output, { timeout: 30_000 }).toContain('开始处理任务');
    // 57P03 就是数据库正在重启时给的错误。
    await pool.query(`create function unavailable() returns trigger language plpgsql as
      $$ begin raise exception 'the database system is starting up' using errcode = '57P03'; end $$`);
    await pool.query(`create trigger unavailable before insert on received_results
      for each row execute function unavailable()`);
    const [job] = (await me.speak(shot.id)).jobs as [Job];
    await expect.poll(services.output, { timeout: 15_000 }).toContain('还没有保存，1 秒后重试');
    services.pressCtrlC();
    await expect.poll(services.output).toContain('有 1 个结果已经拿到，但数据库连不上');
    expect(services.output()).not.toContain('在等供应商的结果');
    await pool.query('drop trigger unavailable on received_results');
    await expect.poll(services.stopped, { timeout: 30_000 }).toBe(true);
    expect((await me.readJob(job.id)).costState).toBe('settled');
    expect(['succeeded', 'downloading']).toContain((await me.readJob(job.id)).status);
  } finally {
    services.forceStop();
  }
});
