import type { SignedIn, Work } from '@green-fruit/shared';
import { vi } from 'vitest';
import { browserOf, gfs, gfsOk, query } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { PASSWORD } from '../../../test/support/password.ts';
import { freePort } from '../../../test/support/ports.ts';
import type { Home } from '../src/home.ts';
import { readLocal } from '../src/local-web.ts';
import { readSettings, saveSettings } from '../src/settings.ts';

vi.setConfig({ testTimeout: 120_000 });

const RISK = '这台电脑上能运行程序的人和 agent，都能用它、都能批准花钱';

/** 新装好的一份，什么都没有选，端口随机。 */
async function installPlainly(home: Home): Promise<string> {
  const said = await gfsOk(home.root, ['setup']);
  saveSettings(home, { ...readSettings(home), port: await freePort() });
  return said;
}
const readWorks = async (home: Home) =>
  (await browserOf(home).send('GET', '/api/works')).statusCode;

test.concurrent('新装的默认不用登录：不问用户名和密码，打开就能用；随时改成要登录，再改回来，都是同一个账号', async ({
  emptyHome,
  expect,
}) => {
  const home = await emptyHome();
  const said = await installPlainly(home);
  expect(said).toContain(`网页不用登录：${RISK}。几个人共用的电脑，请选要登录`);
  expect(said).not.toContain('密码');
  expect(await gfsOk(home.root, ['start'])).toContain('请在浏览器里打开');

  const page = browserOf(home);
  const me = (await page.send('GET', '/api/session')).json<SignedIn>();
  expect(me).toMatchObject({ username: 'owner', role: 'admin', needsSignIn: false });
  const created = await page.send('POST', '/api/works', {
    body: {
      requestId: crypto.randomUUID(),
      name: '不用登录时建的',
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '',
    },
  });
  expect(created.statusCode).toBe(201);
  // 装好的那一份也只认本机的写法。
  const { port = 0 } = readSettings(home);
  expect((await readLocal(port, '/api/works')).status).toBe(200);
  expect((await readLocal(port, '/api/works', 5000, `evil.example:${port}`)).status).toBe(403);
  expect(await gfsOk(home.root, ['status'])).toContain('网页不用登录');
  expect(await gfsOk(home.root, ['login'])).toContain('gfs login on');

  // 没有密码，先设好再改。密码不行就什么都不改，一直在运行。
  const short = await gfs(home.root, ['login', 'on'], { input: 'short\n' });
  expect([short.code, short.output]).toEqual([1, expect.stringContaining('密码至少')]);
  expect(await readWorks(home)).toBe(200);
  const on = await gfsOk(home.root, ['login', 'on'], { input: `${PASSWORD}\n` });
  expect(on).toContain('改好了，网页现在要登录');
  expect(on).toContain(`http://127.0.0.1:${port}`);
  expect(await readWorks(home)).toBe(401);
  const signedIn = browserOf(home);
  expect((await signedIn.signIn('owner')).statusCode).toBe(200);
  expect((await signedIn.send('GET', '/api/session')).json<SignedIn>()).toEqual({
    ...me,
    needsSignIn: true,
  });
  expect((await signedIn.send('GET', '/api/works')).json<Work[]>()).toHaveLength(1);
  expect(await gfsOk(home.root, ['status'])).toContain('网页要登录');

  // 改成不用登录要先同意。
  const unasked = await gfs(home.root, ['login', 'off']);
  expect([unasked.code, unasked.output]).toEqual([1, expect.stringContaining('加上 --yes')]);
  expect(await readWorks(home)).toBe(401);
  const off = await gfsOk(home.root, ['login', 'off', '--yes']);
  expect(off).toContain(RISK);
  expect(off).toContain('改好了，网页现在不用登录');
  expect((await browserOf(home).send('GET', '/api/session')).json()).toEqual(me);
  expect(await gfsOk(home.root, ['login', 'off', '--yes'])).toContain('本来就不用登录');

  // 设过的密码还在，不再问。
  expect(await gfsOk(home.root, ['login', 'on'])).not.toContain('设一个');
  expect((await browserOf(home).signIn('owner')).statusCode).toBe(200);
  const wrong = await gfs(home.root, ['login', 'maybe']);
  expect([wrong.code, wrong.output]).toEqual([1, expect.stringContaining('gfs login on')]);
});

test.concurrent('原来就要登录的不悄悄改变；有几个账号时写明打开算谁的；停着的时候改，改完还是停着', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  // 有这个选项之前装的，设置里没有这一项。
  saveSettings(home, { port: readSettings(home).port });
  expect(await gfsOk(home.root, ['setup'])).not.toContain(RISK);
  expect(readSettings(home).signIn).toBeUndefined();
  expect(await gfsOk(home.root, ['login', 'on'])).toContain('本来就要登录');
  // 自己选过的，更新之后不再说可以改。
  expect(readSettings(home).signIn).toBe(true);
  await gfsOk(home.root, ['start']);
  expect(await readWorks(home)).toBe(401);
  const owner = browserOf(home);
  await owner.signIn();
  const added = await owner.send('POST', '/api/members', {
    body: { username: 'helper', password: PASSWORD },
  });
  expect(added.statusCode).toBe(201);
  await gfsOk(home.root, ['stop']);

  const off = await gfsOk(home.root, ['login', 'off', '--yes']);
  expect(off).toContain('都算是 owner');
  expect(off).toContain('别的账号（helper）留着');
  expect(await gfsOk(home.root, ['status']).catch((error) => String(error))).toContain(
    '没有在运行',
  );
  expect(off).not.toContain('不是你平时用的话');
  // 选了要登录，对不上就停下，不能当作做成了。
  const mismatched = await gfs(home.root, ['setup', '--with-login']);
  expect([mismatched.code, mismatched.output]).toEqual([
    1,
    expect.stringContaining(
      '--with-login 没有起作用，什么都没有改。要改成要登录，执行：gfs login on',
    ),
  ]);
  expect(readSettings(home).signIn).toBe(false);
  await gfsOk(home.root, ['start']);
  // 原来登录着的网页接着用，不会被当成别人。
  expect((await owner.send('GET', '/api/session')).json()).toMatchObject({
    username: 'owner',
    needsSignIn: false,
  });
  expect(await query(home, 'select username from users order by created_at')).toEqual([
    { username: 'owner' },
    { username: 'helper' },
  ]);
  // 手工改了设置，正在运行的还没有变：照实说，再执行一次真的改过来。
  saveSettings(home, { ...readSettings(home), signIn: true });
  expect(await gfsOk(home.root, ['status'])).toContain(
    '正在运行的网页不用登录，但是设置里写的是要登录，重新启动才变',
  );
  expect(await gfsOk(home.root, ['login'])).toContain('正在运行的网页不用登录');
  expect(await gfsOk(home.root, ['login', 'on'])).toContain('改好了，网页现在要登录');
  expect(await readWorks(home)).toBe(401);
  // 又多了一个管理员：写明怎样换成平时用的那个。
  await query(home, "update users set role = 'admin' where username = 'helper'");
  expect(await gfsOk(home.root, ['login', 'off', '--yes'])).toContain('owner 不是你平时用的话');
  // 设了密码也说清楚现在用不上。
  const said = await gfsOk(home.root, ['password', 'helper'], { input: `${PASSWORD}\n` });
  expect(said).toContain('现在网页不用登录');
});

test.concurrent('选了要登录：照旧设用户名和密码；中途断了再装，也不会变成不用登录', async ({
  emptyHome,
  expect,
}) => {
  const home = await emptyHome();
  const stopped = await gfs(home.root, ['setup', '--with-login', '--username', 'me']);
  expect(stopped.code).toBe(1);
  const forgotten = await gfs(home.root, ['setup']);
  expect([forgotten.code, forgotten.output]).toEqual([1, expect.stringContaining('用户名')]);
  await gfsOk(home.root, ['setup', '--with-login', '--username', 'me'], {
    input: `${PASSWORD}\n`,
  });
  expect(readSettings(home).signIn).toBe(true);
  // 再执行一次，没有写要登录，也不改。
  await gfsOk(home.root, ['setup']);
  expect(readSettings(home).signIn).toBe(true);
  saveSettings(home, { ...readSettings(home), port: await freePort() });
  await gfsOk(home.root, ['start']);
  expect(await readWorks(home)).toBe(401);
  expect((await browserOf(home).signIn('me')).statusCode).toBe(200);
});

test.concurrent('备份带着要不要登录：恢复的和现在的不一样时先说，恢复之后和备份那时一样', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const backUp = async () => {
    const said = await gfsOk(home.root, ['backup']);
    return /gfs restore "([^"]+)"/.exec(said)?.[1] ?? '';
  };
  const withLogin = await backUp();
  await gfsOk(home.root, ['login', 'off', '--yes']);
  const without = await backUp();

  const toLogin = await gfsOk(home.root, ['restore', withLogin, '--yes']);
  expect(toLogin).toContain('现在网页不用登录，那一份要登录');
  expect(toLogin).toContain('恢复好了，用备份那时的用户名和密码登录');
  await gfsOk(home.root, ['start']);
  expect(await readWorks(home)).toBe(401);

  const toOpen = await gfsOk(home.root, ['restore', without, '--yes']);
  expect(toOpen).toContain('现在网页要登录，那一份不用登录');
  expect(toOpen).toContain(RISK);
  expect(toOpen).toContain('恢复好了，网页不用登录');
  expect(await readWorks(home)).toBe(200);

  // 一样的不多说。
  expect(await gfsOk(home.root, ['restore', without, '--yes'])).not.toContain('那一份');
});

test.concurrent('换电脑：带过来的那一份跟着旧电脑，不用登录的写明；和 --with-login 对不上的不装', async ({
  installedHome,
  emptyHome,
  expect,
}) => {
  const old = await installedHome();
  await gfsOk(old.root, ['login', 'off', '--yes']);
  const said = await gfsOk(old.root, ['backup', '--portable']);
  const copied = /^ {2}(\/.+)$/m.exec(said)?.[1] ?? '';
  const home = await emptyHome();
  const refused = await gfs(home.root, ['setup', '--from-backup', copied, '--with-login']);
  expect([refused.code, refused.output]).toEqual([1, expect.stringContaining('对不上，没有装')]);
  // 装好就自己启动。
  const installed = await gfsOk(home.root, ['setup', '--from-backup', copied]);
  expect(installed).toContain(`网页不用登录：${RISK}`);
  expect(installed).not.toContain('用原来的用户名和密码登录');
  expect(await readWorks(home)).toBe(200);
});
