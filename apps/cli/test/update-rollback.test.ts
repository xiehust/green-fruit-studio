import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { dumpTables } from '../../../test/support/dump.ts';
import { browserOf, pidsOf, processesOf, query } from '../../../test/support/gfs.ts';
import { KEY, readyToSubmit } from '../../../test/support/magi-home.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import {
  addWork,
  leftIn,
  lookOf,
  makeNew,
  NEW,
  OLD,
  own,
  put,
  replaceIn,
  replacePage,
  runningOld,
  startOwn,
  test,
  tryOwn,
  versionOf,
} from '../../../test/support/update-home.ts';
import type { Home } from '../src/home.ts';
import { readPending } from '../src/pending.ts';
import { readState } from '../src/state.ts';

// 有一条连着更新三回，平常两分钟，GitHub 上慢的机器要三分钟。
vi.setConfig({ testTimeout: 240_000 });

/** 新的一版各处坏了：坏在哪里，应该写出什么原因。 */
const BROKEN: [string, (root: string) => Promise<unknown>, RegExp][] = [
  [
    '迁移出错',
    (root) =>
      replaceIn(join(root, 'packages/db/src/migrate.ts'), 'added_by_new text', 'added_by_new nope'),
    /nope/,
  ],
  [
    '网页服务起不来',
    (root) => put(join(root, 'apps/api/src/main.ts'), "throw new Error('网页坏了');"),
    /网页服务起不来.*网页坏了/s,
  ],
  ['网页打不开', (root) => replacePage(root, '<p>空的</p>'), /打开网页时.*内容不对/],
  [
    '后台起不来',
    (root) => put(join(root, 'apps/worker/src/main.ts'), "throw new Error('后台坏了');"),
    /后台任务起不来.*后台坏了/s,
  ],
  [
    '换不了程序',
    (root) =>
      replaceIn(
        join(root, 'apps/cli/src/commands.ts'),
        "case 'switch':",
        "case 'switch':\n      throw new Problem('换的时候坏了');\n    case 'switch-was':",
      ),
    /换的时候坏了/,
  ],
];
test.concurrent.for(BROKEN)(
  '更新时%s：自动换回原来的程序和数据，正在运行，写明原因',
  async ([name, change, reason], { oldHome, expect }) => {
    const home = await oldHome();
    await addWork(home, '青果');
    const before = await lookOf(home);
    const archive = await makeNew(name, change);
    const { code, output } = await tryOwn(home, 'update', archive, '--yes');
    expect(code, output).toBe(1);
    expect(output).toContain(`没有更新成，已经换回 ${OLD}，正在运行`);
    expect(output).toMatch(reason);
    expect(await versionOf(home)).toBe(OLD);
    expect(pidsOf(home).worker).not.toBe(0);
    expect(await lookOf(home)).toEqual(before);
    expect((await browserOf(home).signIn()).statusCode).toBe(200);
    expect(leftIn(home).filter((one) => !one.startsWith('data-failed-update'))).toEqual(['data']);
  },
);

test.concurrent('更新的命令中途被强行结束：下一次启动时换回来，或者接着做完', async ({
  emptyHome,
  expect,
}) => {
  const { root } = await emptyHome();
  const archive = await makeNew('killed');
  const moments: [string, (home: Home) => boolean, string][] = [
    ['刚开始换', (home) => existsSync(home.pending), OLD],
    ['正在检查网页', (home) => existsSync(home.pending) && readState(home)?.version === NEW, OLD],
    [
      '正在启动',
      (home) => {
        const pending = readPending(home);
        return pending?.kind === 'update' && pending.step === 'starting';
      },
      NEW,
    ],
  ];
  for (const [index, [name, isReached, expected]] of moments.entries()) {
    const home = await runningOld(join(root, String(index)));
    await addWork(home, '青果');
    const { tables } = await lookOf(home);
    const updating = startOwn(home, 'update', archive, '--yes');
    await vi.waitUntil(() => isReached(home), { timeout: 60_000, interval: 5 });
    updating.child.kill('SIGKILL');
    await updating.finished;
    const started = await own(home, 'start');
    // 管理进程自己启动好了的，更新已经算做完，不用再说。
    if (expected === OLD) expect(started, name).toContain('时中断了');
    expect(await versionOf(home), name).toBe(expected);
    const now = await dumpTables((sql) => query(home, sql), {
      works: ['id', 'name'],
      users: ['id', 'username', 'password_hash'],
    });
    expect(now.tables.works, name).toHaveLength(1);
    expect(now.tables.users, name).toHaveLength(tables.users?.length ?? -1);
    expect(leftIn(home), name).toEqual(['data']);
    expect((await browserOf(home).signIn()).statusCode, name).toBe(200);
    await own(home, 'stop');
    expect(processesOf(home.root), name).toEqual([]);
  }
});

test.concurrent('更新的命令被强行结束、新的一版已经用起来了：之后启动不了，也不会把数据换回去', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  await addWork(home, '青果');
  const updating = startOwn(home, 'update', await makeNew('used'), '--yes');
  // 新的管理进程已经在启动时，才结束更新的命令：它和终端无关，会自己启动好。
  const isStarting = () => {
    const pending = readPending(home);
    const isLast = pending?.kind === 'update' && pending.step === 'starting';
    return isLast && readState(home)?.status === 'starting';
  };
  await vi.waitUntil(isStarting, { timeout: 60_000, interval: 5 });
  updating.child.kill('SIGKILL');
  await updating.finished;
  await vi.waitUntil(() => readState(home)?.status === 'running' && !readPending(home), {
    timeout: 60_000,
    interval: 20,
  });
  await addWork(home, '更新之后做的');
  await own(home, 'stop');

  await writeFile(home.options, 'SIMULATED_STEP_MS=abc\n');
  const failed = await tryOwn(home, 'start');
  expect([failed.code, failed.output]).toEqual([1, expect.stringContaining('SIMULATED_STEP_MS')]);
  expect(failed.output).not.toContain('换回');
  expect(await versionOf(home)).toBe(NEW);
  await writeFile(home.options, '');
  await own(home, 'start');
  expect(await query(home, 'select name from works order by created_at')).toEqual([
    { name: '青果' },
    { name: '更新之后做的' },
  ]);
  expect(leftIn(home)).toEqual(['data']);
});

test.concurrent('正在换回来时被强行结束：下一次接着换，不再试新的一版', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  await addWork(home, '青果');
  const before = await lookOf(home);
  const archive = await makeNew('undoing', (root) =>
    put(join(root, 'apps/worker/src/main.ts'), "throw new Error('后台坏了');"),
  );
  const updating = startOwn(home, 'update', archive, '--yes');
  // 程序已经换回旧的，数据还没有：这时断开最容易弄混。
  await vi.waitUntil(
    async () => {
      const pending = readPending(home);
      return pending?.kind === 'update' && pending.undoing && (await versionOf(home)) === OLD;
    },
    { timeout: 90_000, interval: 2 },
  );
  updating.child.kill('SIGKILL');
  await updating.finished;
  await own(home, 'start');
  expect(await versionOf(home)).toBe(OLD);
  expect(await lookOf(home)).toEqual(before);
  expect(pidsOf(home).worker).not.toBe(0);
});

test.concurrent('排队的真实任务：后台没有启动过就换回来的，照旧排队；启动过的，改成状态不明', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  const fake = await startSandAi({ key: KEY });
  try {
    await own(home, 'stop');
    const { me, shot } = await readyToSubmit(home, fake, () => own(home, 'start'));
    fake.next('create', ({ reply }) =>
      reply(400, { code: 'insufficient_credits', message: '', details: {} }),
    );
    const job = await me.submitVideo(shot);
    await vi.waitUntil(async () => (await me.readJob(job.id)).problem.includes('余额'), {
      timeout: 40_000,
    });
    const created = fake.count('create');

    const badWeb = await makeNew('queued-web', (root) => replacePage(root, ''));
    const first = await tryOwn(home, 'update', badWeb, '--yes');
    expect([first.code, first.output]).toEqual([1, expect.not.stringContaining('状态不明')]);
    expect((await me.readJob(job.id)).status).toBe('queued');

    const badWorker = await makeNew('queued-worker', (root) =>
      put(join(root, 'apps/worker/src/main.ts'), "throw new Error('后台坏了');"),
    );
    const second = await tryOwn(home, 'update', badWorker, '--yes');
    expect([second.code, second.output]).toEqual([
      1,
      expect.stringContaining('有 1 个真实任务还没有交给供应商'),
    ]);
    expect((await me.readJob(job.id)).status).toBe('unknown');
    const [aside] = leftIn(home).filter((name) => name.startsWith('data-failed-update'));
    expect(second.output).toContain(join(home.root, aside ?? '没有'));
    expect(fake.count('create')).toBe(created);
  } finally {
    await fake.stop();
  }
});
