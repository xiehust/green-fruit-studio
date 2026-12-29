import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { vi } from 'vitest';
import {
  browserOf,
  gfs,
  gfsOk,
  pidsOf,
  processesOf,
  query,
  startGfs,
} from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { PASSWORD } from '../../../test/support/password.ts';
import { freePort } from '../../../test/support/ports.ts';
import type { Home } from '../src/home.ts';
import { logPath } from '../src/logs.ts';
import { readSettings, saveSettings } from '../src/settings.ts';
import { readState } from '../src/state.ts';

vi.setConfig({ testTimeout: 90_000 });

const isUp = async (home: Home) => {
  const response = await fetch(`http://127.0.0.1:${readSettings(home).port}/api/health`).catch(
    () => null,
  );
  return response?.ok === true;
};

test.concurrent('启动后能登录，再启动只告诉网址，停下之后一个进程也不剩', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const { port } = readSettings(home);
  const status = await gfs(home.root, ['status']);
  expect([status.code, status.output]).toEqual([1, expect.stringContaining('没有在运行')]);

  const first = await gfsOk(home.root, ['start']);
  expect(first).toContain(`请在浏览器里打开：http://127.0.0.1:${port}`);
  expect((await browserOf(home).signIn()).statusCode).toBe(200);
  const pids = pidsOf(home);
  const again = await gfsOk(home.root, ['start']);
  expect(again).toContain(`http://127.0.0.1:${port}`);
  expect(pidsOf(home)).toEqual(pids);

  const running = await gfsOk(home.root, ['status']);
  expect(running).toContain('正在运行，版本 开发版');
  for (const part of ['数据库', '网页服务', '后台任务'])
    expect(running).toContain(`${part}：运行了`);
  expect(running).toContain(`http://127.0.0.1:${port}`);

  expect(await gfsOk(home.root, ['stop'])).toContain('已经停好了');
  expect(processesOf(home.root)).toEqual([]);
  expect(await gfsOk(home.root, ['stop'])).toContain('本来就没有在运行');
});

test.concurrent('网页只监听本机，数据库不开端口，只有自己能连', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const listening = readFileSync('/proc/net/tcp', 'utf8') + readFileSync('/proc/net/tcp6', 'utf8');
  const port = Number(readSettings(home).port).toString(16).toUpperCase().padStart(4, '0');
  const addresses = [...listening.matchAll(/^\s*\d+: (\S+):(\w{4}) \S+ 0A /gm)].flatMap(
    ([, address, one]) => (one === port ? [address] : []),
  );
  expect(addresses).toEqual(['0100007F']);
  const [settings] = await query(
    home,
    `select current_setting('listen_addresses') as listen, current_setting('timezone') as zone,
       (select concat_ws(' ', datcollate, datlocprovider, datlocale) from pg_database
        where datname = current_database()) as locale`,
  );
  expect(settings).toEqual({ listen: '', zone: 'UTC', locale: 'C b C.UTF-8' });
  expect(statSync(`${home.run}/.s.PGSQL.5432`).mode & 0o777).toBe(0o700);
  for (const path of [home.root, home.data, home.run, home.logs]) {
    expect(statSync(path).mode & 0o077, path).toBe(0);
  }
  for (const path of [home.secrets, logPath(home, 'api')]) {
    expect(statSync(path).mode & 0o077, path).toBe(0);
  }
});

test.concurrent('家目录里有空格和中文，系统语言是英文、时区是上海，也能用', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome(`我的 home, "a"`);
  const env = { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'Asia/Shanghai' };
  await gfsOk(home.root, ['start'], { env });
  expect((await browserOf(home).signIn()).statusCode).toBe(200);
  const rows = await query<{ word: string }>(
    home,
    `select word from (values ('b'), ('A'), ('a'), ('B'), ('阿')) as t (word) order by word`,
  );
  expect(rows.map((row) => row.word)).toEqual(['A', 'B', 'a', 'b', '阿']);
  expect(await query(home, `select current_setting('timezone') as zone`)).toEqual([
    { zone: 'UTC' },
  ]);
  await gfsOk(home.root, ['stop'], { env });
});

test.concurrent('两个窗口同时启动，只会有一套，两边都告诉网址', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const outcomes = await Promise.all([1, 2, 3].map(() => gfs(home.root, ['start'])));
  for (const { code, output } of outcomes) {
    expect(code, output).toBe(0);
    expect(output).toContain(`http://127.0.0.1:${readSettings(home).port}`);
  }
  const commands = processesOf(home.root).map((one) => one.command);
  expect(commands.filter((one) => one.includes('supervise'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes('apps/api/src/main.ts'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes('apps/worker/src/main.ts'))).toHaveLength(1);
  expect(commands.filter((one) => one.includes('/bin/postgres'))).toHaveLength(1);
});

test.concurrent('启动的同时要求停下，最后是停好的', async ({ installedHome, expect }) => {
  const home = await installedHome();
  const starting = startGfs(home.root, ['start']);
  await expect.poll(() => readState(home)?.status, { timeout: 20_000 }).toBeDefined();
  // 绕过排队，直接要求管理进程停下，这时它可能正在等数据库。
  process.kill(readState(home)?.pid ?? 0, 'SIGTERM');
  const { code, output } = await starting.finished;
  expect([code, output]).toEqual([1, expect.stringContaining('启动到一半，被要求停下了')]);
  expect(processesOf(home.root)).toEqual([]);
});

test.concurrent('端口被占了就换一个，说清楚，以后一直用它', async ({ installedHome, expect }) => {
  const home = await installedHome();
  const wanted = readSettings(home).port as number;
  const other = createServer().listen(wanted, '127.0.0.1');
  await once(other, 'listening');
  try {
    const output = await gfsOk(home.root, ['start']);
    const { port } = readSettings(home);
    expect(port).not.toBe(wanted);
    expect(output).toContain(`${wanted} 端口被别的程序占着，换成了 ${port}，以后一直用它`);
    expect(await isUp(home)).toBe(true);
    await gfsOk(home.root, ['stop']);
    other.close();
    await once(other, 'close');
    expect(await gfsOk(home.root, ['start'])).toContain(`http://127.0.0.1:${port}`);
    expect(readSettings(home).port).toBe(port);
  } finally {
    other.close();
  }
});

test.concurrent('几套同时第一次启动，抢同一个端口：各用各的，写的网址是自己的', async ({
  installedHome,
  expect,
}) => {
  const port = await freePort();
  const homes = await Promise.all([1, 2, 3].map(() => installedHome()));
  for (const home of homes) saveSettings(home, { port });
  const outputs = await Promise.all(homes.map((home) => gfsOk(home.root, ['start'])));
  const ports = homes.map((home) => readState(home)?.port);
  expect(new Set(ports).size).toBe(3);
  for (const [index, output] of outputs.entries()) {
    expect(output).toContain(`http://127.0.0.1:${ports[index]}`);
  }
});

test.concurrent('可以自己指定端口；正在运行时要先停下', async ({ installedHome, expect }) => {
  const home = await installedHome();
  const port = await freePort();
  await gfsOk(home.root, ['start', '--port', String(port)]);
  expect(readSettings(home).port).toBe(port);
  const refused = await gfs(home.root, ['start', '--port', String(port + 1)]);
  expect([refused.code, refused.output]).toEqual([1, expect.stringContaining('先执行 gfs stop')]);
  for (const wrong of ['80', 'abc', '70000']) {
    expect((await gfs(home.root, ['start', '--port', wrong])).output).toContain('1024 到 65535');
  }
});

test.concurrent('启动它的终端关掉之后，照样运行', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const { gfs: pid } = pidsOf(home);
  // 自己是一个会话的头，没有终端，所以终端关掉时收不到任何信号。
  const [, , , , group, session, terminal] = readFileSync(`/proc/${pid}/stat`, 'utf8')
    .replace(/\(.*\)/, 'x')
    .split(' ');
  expect([group, session, terminal]).toEqual([String(pid), String(pid), '0']);
});

test.concurrent('通过 SSH 登录时，写出自己电脑上要执行的转发命令', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const env = { SSH_CONNECTION: '203.0.113.9 50000 198.51.100.7 22' };
  const { port } = readSettings(home);
  const command = new RegExp(`ssh -N -L ${port}:127\\.0\\.0\\.1:${port} \\S+@198\\.51\\.100\\.7`);
  expect(await gfsOk(home.root, ['start'], { env })).toMatch(command);
  expect(await gfsOk(home.root, ['status'], { env })).toMatch(command);
  const other = { SSH_CONNECTION: '203.0.113.9 50000 198.51.100.7 2222' };
  expect(await gfsOk(home.root, ['status'], { env: other })).toContain(' -p 2222 ');
});

test.concurrent('重设密码：运行着和停着都行，原来登录着的要重新登录', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const next = 'another long password';
  expect(await gfsOk(home.root, ['password'], { input: `${next}\n` })).toContain(
    'owner 的密码改好了',
  );
  expect(processesOf(home.root)).toEqual([]);
  await gfsOk(home.root, ['start']);
  const browser = browserOf(home);
  expect((await browser.signIn('owner', PASSWORD)).statusCode).toBe(401);
  expect((await browser.signIn('owner', next)).statusCode).toBe(200);
  await gfsOk(home.root, ['password', 'owner'], { input: `${PASSWORD}\n` });
  expect((await browser.send('GET', '/api/works')).statusCode).toBe(401);
  expect((await browser.signIn('owner', PASSWORD)).statusCode).toBe(200);

  expect((await gfs(home.root, ['password', 'nobody'])).output).toContain('没有叫 nobody 的账号');
  const short = await gfs(home.root, ['password'], { input: 'short\n' });
  expect(short.code).toBe(1);
  expect(short.output).not.toContain('short\n');
});

test.concurrent('看日志：全部、一个、一直看；里面没有密钥', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const all = await gfsOk(home.root, ['logs']);
  for (const name of ['gfs', 'database', 'api', 'worker']) expect(all).toContain(`── ${name}（`);
  const one = await gfsOk(home.root, ['logs', 'worker']);
  expect(one).toContain('后台任务进程已启动');
  expect(one).not.toContain('── api');
  expect((await gfs(home.root, ['logs', 'web'])).output).toContain('没有叫 web 的日志');

  const following = startGfs(home.root, ['logs', '-f', 'api']);
  await expect.poll(following.output, { timeout: 20_000 }).toContain('── api');
  await sleep(300);
  const before = following.output().length;
  await browserOf(home).signIn('owner', 'wrong password here');
  await expect.poll(() => following.output().length, { timeout: 20_000 }).toBeGreaterThan(before);
  following.child.kill('SIGINT');
  await following.finished;

  await gfsOk(home.root, ['stop']);
  const secrets = Object.values(JSON.parse(readFileSync(home.secrets, 'utf8')) as object);
  expect(secrets).toHaveLength(2);
  for (const name of ['gfs', 'database', 'api', 'worker'] as const) {
    const text = readFileSync(logPath(home, name), 'utf8');
    for (const secret of [...secrets, PASSWORD]) expect(text).not.toContain(secret);
  }
});

test.concurrent('还没有装好时说明先安装，不留下任何东西', async ({ installedHome, expect }) => {
  const home = await installedHome();
  const missing = `${home.root}-none`;
  for (const command of ['start', 'stop', 'password', 'status']) {
    const { code, output } = await gfs(missing, [command]);
    expect([code, output]).toEqual([1, expect.stringContaining('请先执行 install.sh')]);
  }
  expect(existsSync(missing)).toBe(false);
  expect((await gfs(home.root, ['begin'])).output).toContain('没有 begin 这个命令');
  expect((await gfs('relative/path', ['status'])).output).toContain('以 / 开头');
});

test.concurrent('设置文件写坏了，停下来说是哪个文件，不把内容写出来', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await writeFile(home.secrets, '{"sessionSecret":"do-not-show"');
  const { code, output } = await gfs(home.root, ['start']);
  expect([code, output]).toEqual([1, expect.stringContaining(home.secrets)]);
  expect(output).not.toContain('do-not-show');
  expect(processesOf(home.root)).toEqual([]);
});

test.concurrent('可选设置里只认那几项，不能改掉连接和密钥', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await writeFile(home.options, 'SIMULATED_STEP_MS=50\nHOST=0.0.0.0\nPGHOST=/nowhere\nPORT=1\n');
  saveSettings(home, { port: await freePort() });
  await gfsOk(home.root, ['start']);
  expect(await isUp(home)).toBe(true);
  const environment = (pid: number) => readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  const { api, worker } = pidsOf(home);
  expect(environment(worker)).toContain('SIMULATED_STEP_MS=50');
  expect(environment(api)).toContain('HOST=127.0.0.1');
  expect(environment(worker)).not.toContain('HOST=0.0.0.0');
});
