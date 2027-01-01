import { join } from 'node:path';
import { vi } from 'vitest';
import { browserOf, pidsOf } from '../../../test/support/gfs.ts';
import { KEY, readyToSubmit } from '../../../test/support/magi-home.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import {
  addWork,
  leftIn,
  lookOf,
  makeNew,
  OLD,
  own,
  put,
  replaceIn,
  replacePage,
  test,
  tryOwn,
  versionOf,
} from '../../../test/support/update-home.ts';

// 更新到一半被强行结束的在 update-interrupted.test.ts。几条同时跑，GitHub 上慢的机器要两三分钟。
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
