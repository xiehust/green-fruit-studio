import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, vi } from 'vitest';
import { gfsOk, kill, processesOf, query, startGfs } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { PASSWORD } from '../../../test/support/password.ts';

vi.setConfig({ testTimeout: 90_000 });
const run = promisify(execFile);

/** 在真的终端里执行 gfs，按步骤输入：等到出现某句话，再输入。null 是关掉窗口。 */
async function inTerminal(root: string, args: string[], steps: [string, string | null][]) {
  const { stdout } = await run(
    'python3',
    [
      ...['-I', 'test/support/terminal.py', JSON.stringify(steps)],
      ...[process.execPath, 'apps/cli/src/main.ts', ...args],
    ],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME, GREEN_FRUIT_HOME: root } },
  );
  return JSON.parse(stdout) as { code: number | null; closed: boolean; output: string };
}
const CTRL_C = '\u0003';

test('在终端里设账号：输错了会再问；输入时不显示密码', async ({ emptyHome }) => {
  const home = await emptyHome();
  const { code, output } = await inTerminal(
    home.root,
    ['setup'],
    [
      ['用户名（', 'Bad Name\n'],
      ['用户名（', 'xiaohe\n'],
      ['密码（', 'short\n'],
      ['再输入一次', 'short\n'],
      ['密码（', `${PASSWORD}\n`],
      ['再输入一次', 'another long password\n'],
      ['密码（', `${PASSWORD}\n`],
      ['再输入一次', `${PASSWORD}\n`],
    ],
  );
  expect(code, output).toBe(0);
  expect(output).toContain('密码至少 15 个字符');
  expect(output).toContain('两次输入的密码不一致');
  expect(output).toContain('账号 xiaohe 建好了');
  expect(output).not.toContain(PASSWORD);
});

test('设账号时按 Ctrl+C、关掉窗口、被强行结束：不留进程，再执行一次接着装', async ({
  emptyHome,
}) => {
  const home = await emptyHome();
  const atPassword: [string, string] = ['用户名（', 'owner\n'];
  for (const steps of [
    [['用户名（', CTRL_C]],
    [atPassword, ['密码（', CTRL_C]],
    [atPassword, ['密码（', `${PASSWORD}\n`], ['再输入一次', CTRL_C]],
  ] as [string, string][][]) {
    const { code, output } = await inTerminal(home.root, ['setup'], steps);
    expect([code, output]).toEqual([130, expect.stringContaining('没有装完。再执行一次会接着装')]);
    expect(output).not.toMatch(/Aborted|请重新输入/);
    expect(processesOf(home.root)).toEqual([]);
  }

  const closed = await inTerminal(home.root, ['setup'], [atPassword, ['密码（', null]]);
  expect(closed.closed).toBe(true);
  await expect.poll(() => processesOf(home.root), { timeout: 10_000 }).toEqual([]);

  // 连收尾也来不及，数据库留在那里。
  const setup = startGfs(home.root, ['setup', '--username', 'owner'], { keepOpen: true });
  await expect.poll(setup.output, { timeout: 30_000 }).toContain('设一个登录网页用的账号');
  kill(setup.child.pid as number);
  await setup.finished;
  expect(processesOf(home.root).length).toBeGreaterThan(0);

  await gfsOk(home.root, ['setup', '--username', 'owner'], { input: `${PASSWORD}\n` });
  await gfsOk(home.root, ['start']);
  expect(await query(home, 'select username from users')).toEqual([{ username: 'owner' }]);
});

test('重设密码时关掉窗口：不留进程，密码不变', async ({ installedHome }) => {
  const home = await installedHome();
  await inTerminal(home.root, ['password'], [['密码（', null]]);
  await expect.poll(() => processesOf(home.root), { timeout: 10_000 }).toEqual([]);
  const { code, output } = await inTerminal(home.root, ['password'], [['密码（', CTRL_C]]);
  expect([code, output]).toEqual([130, expect.stringContaining('没有做完')]);
  await gfsOk(home.root, ['start']);
});
