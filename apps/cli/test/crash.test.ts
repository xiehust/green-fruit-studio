import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Job } from '@green-fruit/shared';
import { vi } from 'vitest';
import {
  browserOf,
  gfs,
  gfsOk,
  kill,
  pidsOf,
  processesOf,
  query,
} from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { change, settingsClient } from '../../api/test/support.ts';
import type { Home } from '../src/home.ts';
import { readState } from '../src/state.ts';
import { ffmpegOf } from '../src/tools.ts';

vi.setConfig({ testTimeout: 120_000 });
const WAIT = { timeout: 30_000 };
const run = promisify(execFile);

/** 三个都在运行，而且都能用。 */
async function isHealthy(home: Home): Promise<boolean> {
  const { database, api, worker } = pidsOf(home);
  if (!database || !api || !worker) return false;
  const health = await fetch(`http://127.0.0.1:${readState(home)?.port}/api/health`).catch(
    () => null,
  );
  return health?.ok === true;
}

test.concurrent.for(['database', 'api', 'worker'] as const)(
  '%s 被强行结束后会被拉起来，别的不受影响，停止时也不剩',
  async (name, { installedHome, expect }) => {
    const home = await installedHome();
    await gfsOk(home.root, ['start']);
    const before = pidsOf(home);
    kill(before[name]);
    await expect
      .poll(async () => pidsOf(home)[name] !== before[name] && (await isHealthy(home)), WAIT)
      .toBe(true);
    const after = pidsOf(home);
    expect(after.gfs).toBe(before.gfs);
    for (const other of ['database', 'api', 'worker'] as const) {
      if (other !== name) expect(after[other], other).toBe(before[other]);
    }
    expect((await browserOf(home).signIn()).statusCode).toBe(200);
    expect(await gfsOk(home.root, ['status'])).toContain('自己退出过 1 次，都拉起来了');
  },
);

test.concurrent('管理进程被强行结束后，它管的会自己停下，再启动能接上', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const before = pidsOf(home);
  kill(before.gfs);
  await gfsOk(home.root, ['start']);
  const after = pidsOf(home);
  for (const name of ['gfs', 'database', 'api', 'worker'] as const) {
    expect(after[name], name).not.toBe(before[name]);
    expect(existsSync(`/proc/${before[name]}`), name).toBe(false);
  }
  expect(await isHealthy(home)).toBe(true);
  // 每种只有一个。
  const commands = processesOf(home.root).map((one) => one.command);
  expect(commands.filter((one) => one.includes('/bin/postgres'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes('apps/worker/src/main.ts'))).toHaveLength(1);
});

test.concurrent('管理进程被强行结束后，直接停也能全部停好', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  kill(pidsOf(home).gfs);
  const { output } = await gfs(home.root, ['status']);
  expect(output).toContain('管理进程意外退出了');
  await gfsOk(home.root, ['stop']);
  expect(processesOf(home.root)).toEqual([]);
});

test.concurrent('数据库正在写时全部强行结束，已经说写好的一条不少', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  await query(home, 'create table written (id int primary key, filler text)');
  let confirmed = 0;
  const writing = (async () => {
    while (true) {
      await query(home, `insert into written values (${confirmed + 1}, repeat('x', 50000))`);
      confirmed += 1;
    }
  })().catch(() => {});
  await expect.poll(() => confirmed, WAIT).toBeGreaterThan(30);
  // 像断电一样：一次全部结束，管理进程也来不及拉起别的。
  for (const { pid } of processesOf(home.root)) kill(pid);
  await writing;
  await expect.poll(() => processesOf(home.root), WAIT).toEqual([]);

  expect((await gfs(home.root, ['status'])).output).toContain('上次没有正常停止');
  await gfsOk(home.root, ['start']);
  const [row] = await query<{ count: number; last: number }>(
    home,
    'select count(*)::int as count, max(id) as last from written where length(filler) = 50000',
  );
  // 最后一条可能已经写好，只是没来得及告诉我们。
  expect([confirmed, confirmed + 1]).toContain(row?.count);
  expect(row?.last).toBe(row?.count);
});

test.concurrent('重启之后旧编号正好被别的程序占着，照样能启动，不动那个程序', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  for (const { pid } of processesOf(home.root)) kill(pid);
  await expect.poll(() => processesOf(home.root), WAIT).toEqual([]);

  const other = spawn('sleep', ['300'], { stdio: 'ignore' });
  try {
    for (const path of [
      join(home.database, 'postmaster.pid'),
      join(home.run, '.s.PGSQL.5432.lock'),
    ]) {
      const lines = readFileSync(path, 'utf8').split('\n');
      writeFileSync(path, [other.pid, ...lines.slice(1)].join('\n'));
    }
    // 状态文件里的几个编号也都换成它的。开始时间对不上，所以不会认错。
    const state = readState(home);
    for (const part of Object.values(state?.parts ?? {})) part.pid = other.pid as number;
    writeFileSync(home.state, JSON.stringify({ ...state, pid: other.pid }));

    await gfsOk(home.root, ['start']);
    expect(await isHealthy(home)).toBe(true);
    await gfsOk(home.root, ['stop']);
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
  } finally {
    other.kill('SIGKILL');
  }
});

test.concurrent('后台一直起不来：停下，写明是哪个、为什么；修好之后能启动', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const { ffmpeg, ffprobe } = ffmpegOf(home);
  await rm(ffmpeg);
  await symlink(join(home.root, 'gone'), ffmpeg);
  // 平时的 PATH 里多半有一份能用的 FFmpeg，这里只留下程序要用的 ps。
  const tools = join(home.root, 'only-ps');
  await mkdir(tools);
  await symlink(ffprobe, join(tools, 'ffprobe'));
  await symlink((await run('which', ['ps'])).stdout.trim(), join(tools, 'ps'));
  const env = { PATH: tools };
  const { code, output } = await gfs(home.root, ['start'], { env });
  expect(code, output).toBe(1);
  expect(output).toContain('后台任务起不来，所以全部停下了。找不到 FFmpeg');
  expect(processesOf(home.root)).toEqual([]);
  const status = await gfs(home.root, ['status']);
  expect([status.code, status.output]).toEqual([
    1,
    expect.stringContaining('后台任务起不来，所以全部停下了。找不到 FFmpeg'),
  ]);
  await gfsOk(home.root, ['setup', '--yes']);
  await gfsOk(home.root, ['start']);
  expect(await isHealthy(home)).toBe(true);
});

test.concurrent('数据库一直起不来：原因取自它的日志', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await writeFile(join(home.database, 'postgresql.conf'), 'shared_buffers = nonsense\n');
  const { code, output } = await gfs(home.root, ['start']);
  expect(code).toBe(1);
  expect(output).toContain('数据库起不来，所以全部停下了');
  expect(output).toContain('shared_buffers');
});

const KEY = 'sk-sand-very-secret-7f3a';

/** 装好的一份里有一个能提交的镜头，模型是 MAGI-2，供应商是假的。 */
async function readyToSubmit(home: Home, fake: SandAi) {
  await writeFile(
    home.options,
    Object.entries(fake.env)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
  );
  await gfsOk(home.root, ['start']);
  const browser = browserOf(home);
  await browser.signIn();
  const me = settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
  await me.post('/api/providers', {
    requestId: crypto.randomUUID(),
    name: 'Sand.ai',
    protocol: 'sand_ai',
    auth: 'bearer',
    key: KEY,
  });
  const { shot, work } = await me.newReadyShot();
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: null,
  });
  const { version } = (await me.send('GET', `/api/works/${work.id}`)).json<{ version: number }>();
  await me.send('PATCH', `/api/works/${work.id}`, {
    body: change(version, { videoMode: 'realtime' }),
  });
  return { me, shot };
}

test.concurrent('停止时后台正好在提交真实任务：等它记下来才停，再启动接着取，不重复提交', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const fake = await startSandAi({ key: KEY });
  try {
    const { me, shot } = await readyToSubmit(home, fake);
    // 供应商已经收下、开始收费，但要过一会儿才回答。
    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    fake.next('create', async ({ proceed, reply }) => {
      const { status, body } = proceed();
      reached.resolve();
      await answer.promise;
      reply(status, body);
    });
    const job = await me.submitVideo(shot);
    await reached.promise;
    const stopping = gfs(home.root, ['stop']);
    await sleep(6000);
    // 网页已经停了，后台和数据库还在等。
    expect((await gfs(home.root, ['status'])).output).toContain('后台在等供应商回答');
    expect(pidsOf(home).worker).not.toBe(0);
    answer.resolve();
    const { code, output } = await stopping;
    expect([code, output]).toEqual([0, expect.stringContaining('漏记已经花掉的钱')]);
    expect(output).toContain('已经停好了');
    expect(processesOf(home.root)).toEqual([]);

    await gfsOk(home.root, ['start']);
    let latest: Job = await me.readJob(job.id);
    await expect
      .poll(
        async () => {
          latest = await me.readJob(job.id);
          return latest.status;
        },
        { timeout: 40_000 },
      )
      .toBe('succeeded');
    expect(latest.costState).toBe('settled');
    expect(fake.count('create')).toBe(1);
    await gfsOk(home.root, ['stop']);
  } finally {
    await fake.stop();
  }
});

test.concurrent('正在提交真实任务时管理进程被强行结束：再启动会等它记完，也不重复提交', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const fake = await startSandAi({ key: KEY });
  try {
    const { me, shot } = await readyToSubmit(home, fake);
    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    fake.next('create', async ({ proceed, reply }) => {
      const { status, body } = proceed();
      reached.resolve();
      await answer.promise;
      reply(status, body);
    });
    const job = await me.submitVideo(shot);
    await reached.promise;
    const before = pidsOf(home);
    kill(before.gfs);
    await sleep(1000);
    const starting = gfs(home.root, ['start']);
    await sleep(6500);
    expect(existsSync(`/proc/${before.worker}`)).toBe(true);
    expect((await gfs(home.root, ['status'])).output).toContain('上次的后台还在等供应商回答');
    answer.resolve();
    const { code, output } = await starting;
    expect(code, output).toBe(0);
    expect(output).toContain('上次的后台还在等供应商回答');
    await expect
      .poll(async () => (await me.readJob(job.id)).status, { timeout: 40_000 })
      .toBe('succeeded');
    expect(fake.count('create')).toBe(1);
    await gfsOk(home.root, ['stop']);
  } finally {
    await fake.stop();
  }
});

test.concurrent('运行时删掉了 run 和 logs：还是只有一套，停得下来，再启动就好', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const before = pidsOf(home);
  await rm(home.run, { recursive: true });
  await rm(home.logs, { recursive: true });
  await gfsOk(home.root, ['start']);
  expect(pidsOf(home).gfs).toBe(before.gfs);
  await gfsOk(home.root, ['stop']);
  expect(processesOf(home.root)).toEqual([]);
  await gfsOk(home.root, ['start']);
  expect(await isHealthy(home)).toBe(true);

  // 连状态也删掉了，就说明怎么办，不一直等。
  await rm(home.state);
  const { code, output } = await gfs(home.root, ['stop']);
  expect([code, output]).toEqual([1, expect.stringContaining('pkill -TERM')]);
  kill(pidsOf(home).gfs || before.gfs, 'SIGTERM');
  for (const { pid, command } of processesOf(home.root)) {
    if (command.includes('supervise')) kill(pid, 'SIGTERM');
  }
  await expect.poll(() => processesOf(home.root), WAIT).toEqual([]);
});

test.concurrent('options.env 填错、密钥文件不见了：start 和 status 都写明原因', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await writeFile(home.options, 'SIMULATED_STEP_MS=abc\n');
  const reason = '后台任务起不来，所以全部停下了。原因是：SIMULATED_STEP_MS 必须是大于 0 的毫秒数';
  for (const command of ['start', 'status']) {
    const { code, output } = await gfs(home.root, [command]);
    expect([code, output]).toEqual([1, expect.stringContaining(reason)]);
    expect(output).not.toContain('processTicksAndRejections');
  }
  await writeFile(home.options, '');
  await writeFile(home.settings, '{');
  const status = await gfs(home.root, ['status']);
  expect(status.output).toContain(`启动不了：${home.settings} 的内容不对`);
});

test.concurrent('网页服务卡住不动时，也停得下来', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const { api } = pidsOf(home);
  // 网页服务卡住不动：不能让停止一直等下去。
  kill(api, 'SIGSTOP');
  await gfsOk(home.root, ['stop']);
  expect(processesOf(home.root)).toEqual([]);
});
