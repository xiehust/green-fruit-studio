import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { vi } from 'vitest';
import { pidsOf, processesOf, query } from '../../../test/support/gfs.ts';
import {
  addWork,
  directory,
  installer,
  leftIn,
  lookOf,
  makeNew,
  NEW,
  OLD,
  own,
  put,
  startOwn,
  test,
  tryOwn,
  versionOf,
} from '../../../test/support/update-home.ts';
import { sha256Of } from '../src/download.ts';
import { readSettings } from '../src/settings.ts';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 180_000 });

test('更新：先备份，升级数据库，内容都在；原来没有在运行的不启动；再装同一版什么都不做', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  await addWork(home, '青果');
  const before = await lookOf(home);
  const archive = await makeNew('good');
  const output = await own(home, 'update', archive, '--yes');
  expect(output).toContain(`更新好了，现在是 ${NEW}`);
  // 以前装的照旧要登录，只说一句可以改。
  expect(output).toContain('网页照旧要登录');
  expect(output).toContain('gfs login off');
  const { status } = await fetch(`http://127.0.0.1:${readSettings(home).port}/api/works`);
  expect(status).toBe(401);
  expect(await versionOf(home)).toBe(NEW);
  expect(await own(home, 'status')).toContain(`正在运行，版本 ${NEW}`);
  expect(await query(home, 'select name, added_by_new from works')).toEqual([
    { name: '青果', added_by_new: null },
  ]);
  expect((await lookOf(home)).files).toEqual(before.files);
  expect(leftIn(home)).toEqual(['data']);
  expect(readdirSync(home.backups)).toHaveLength(1);
  expect(await own(home, 'restore')).toContain('更新时自动做的');
  expect(await own(home, 'update', archive, '--yes')).toContain('不用更新');

  // 用新的 install.sh 更新也一样。这里拿旧版的来试：数据库已经比它新，会自动换回来。
  const runOld = (...args: string[]) =>
    run('sh', [installer, '--yes', ...args], {
      env: { PATH: process.env.PATH, HOME: directory, GREEN_FRUIT_HOME: home.root },
    }).catch((error: { stdout: string; stderr: string }) => error);
  // 更旧的不悄悄换上，要写明才行。
  const refused = await runOld();
  expect(refused.stderr).toContain(`这个安装包更旧：现在是 ${NEW}，它是 ${OLD}。没有换`);
  expect(await own(home, 'status')).toContain(`正在运行，版本 ${NEW}`);
  expect(readdirSync(home.backups)).toHaveLength(1);
  const back = await runOld('--older');
  expect(back.stdout + back.stderr).toMatch(
    /已经换回 .*-new，正在运行。原因：.*数据库比这份程序新/s,
  );
  expect(await versionOf(home)).toBe(NEW);

  // 恢复更新前的备份，会自动升级。
  const [first = ''] = readdirSync(home.backups).toSorted();
  await own(home, 'restore', first, '--yes');
  expect(await query(home, 'select name from works')).toEqual([{ name: '青果' }]);
  await own(home, 'stop');
  expect(processesOf(home.root)).toEqual([]);
});

test.concurrent('不用登录的更新之后还是不用登录，不再说可以改；检查的那一会儿要登录，旧版的更新命令也认', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  await own(home, 'login', 'off', '--yes');
  const output = await own(home, 'update', await makeNew('no-sign-in'), '--yes');
  expect(output).toContain(`更新好了，现在是 ${NEW}`);
  expect(output).not.toContain('gfs login off');
  const { status } = await fetch(`http://127.0.0.1:${readSettings(home).port}/api/works`);
  expect(status).toBe(200);
});

test.concurrent('更新的命令是还没有这个设置的旧版时，由新的一版在准备时说可以改', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  await own(home, 'stop');
  // 旧版的更新命令这样叫新的一版准备。
  const prepare = () =>
    run(process.execPath, [join(home.programs, OLD, 'apps/cli/src/main.ts'), 'tools', '--yes'], {
      env: { PATH: process.env.PATH, HOME: '/nonexistent', GREEN_FRUIT_HOME: home.root },
    });
  expect((await prepare()).stdout).not.toContain('gfs login off');
  await mkdir(join(home.programs, 'ancient/apps/cli/src'), { recursive: true });
  await rm(join(home.programs, 'current'));
  await symlink('ancient', join(home.programs, 'current'));
  expect((await prepare()).stdout).toContain('gfs login off（更新好之后再执行）');
  await rm(join(home.programs, 'current'));
  await symlink(OLD, join(home.programs, 'current'));
});

test.concurrent('还没有动手就发现不行的：一直在运行，什么都没有改', async ({ oldHome, expect }) => {
  const home = await oldHome();
  const pids = pidsOf(home);
  const refuse = async (archive: string, expected: RegExp, ...more: string[]) => {
    const { code, output } = await tryOwn(home, 'update', archive, ...more);
    expect([code, output]).toEqual([1, expect.stringMatching(expected)]);
    expect(pidsOf(home)).toEqual(pids);
    expect(await versionOf(home)).toBe(OLD);
    expect(existsSync(home.backups)).toBe(false);
    expect(leftIn(home)).toEqual(['data']);
  };
  await refuse('/nowhere.tar.xz', /找不到/, '--yes');
  const good = await makeNew('untouched');
  await refuse(good, /加上 --yes 再执行一次/);
  await refuse(good, /校验值不对，没有用它/, '--yes', '--sha256', 'a'.repeat(64));
  await rm(`${good}.sha256`);
  await refuse(good, /不知道 .* 的校验值/, '--yes');
  const broken = join(directory, 'not-an-archive.tar');
  await writeFile(broken, 'nothing');
  await refuse(broken, /解不开/, '--yes', '--sha256', await sha256Of(broken));
  const other = await makeNew('other-platform', (root) =>
    put(join(root, 'release.json'), JSON.stringify({ version: NEW, platform: 'darwin-arm64' })),
  );
  await refuse(other, /给 darwin-arm64 用的/, '--yes');
  const useless = await makeNew('useless', (root) =>
    put(join(root, 'apps/cli/src/main.ts'), "throw new Error('坏了');"),
  );
  await refuse(useless, /没有准备好，没有更新/, '--yes');
});

test.concurrent('备份做不成就不更新，照样启动', async ({ oldHome, expect }) => {
  const home = await oldHome();
  await writeFile(home.backups, '占着位置的文件');
  const archive = await makeNew('no-backup');
  const { code, output } = await tryOwn(home, 'update', archive, '--yes');
  expect([code, output]).toEqual([1, expect.stringContaining('备份没有做成，没有更新')]);
  expect(await versionOf(home)).toBe(OLD);
  expect(pidsOf(home).worker).not.toBe(0);
});

test.concurrent('更新的同时启动、关掉窗口：等更新完，只有一套，用的是新的', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  const archive = await makeNew('together');
  const updating = startOwn(home, 'update', archive, '--yes');
  await vi.waitUntil(() => existsSync(home.backups), { timeout: 60_000, interval: 5 });
  // 旧的程序在排队，更新完之后要交给新的做。
  const starting = [1, 2].map(() => tryOwn(home, 'start'));
  updating.child.kill('SIGHUP');
  updating.child.kill('SIGINT');
  const { code, output } = await updating.finished;
  expect(code, output).toBe(0);
  expect(output).toContain('现在不能停');
  for (const outcome of await Promise.all(starting)) {
    expect(outcome.code, outcome.output).toBe(0);
    expect(outcome.output).toContain('另一个窗口正在更新，等它做完');
    expect(outcome.output).toContain('studio 正在运行');
  }
  expect(await own(home, 'status')).toContain(`版本 ${NEW}`);
  const commands = processesOf(home.root).map((one) => one.command);
  expect(commands.filter((one) => one.includes('supervise'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes('/bin/postgres'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes(OLD))).toEqual([]);
});
