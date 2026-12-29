import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { LOCALE_OPTIONS } from '../../apps/cli/src/postgres.ts';
import { bundledPostgres } from './bundled.ts';
import { NAME_PREFIX, OWNER_LABEL, ownerOf, removeLeftovers } from './leftovers.ts';
import { freePort } from './ports.ts';

const run = promisify(execFile);

/** 和 compose.yaml 用同一个版本。 */
const IMAGE = 'postgres:18.7-alpine3.25';

export interface TestPostgres {
  /** 容器的名字，用来直接控制里面的进程。用自带的数据库时是 null，进程就在这台机器上。 */
  container: string | null;
  /** 主机名，或者 Unix socket 所在的目录。 */
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * 在 Linux 上，容器直接用本机的网络。平常的办法会给每个容器建一块网卡，启动和停止时本机的网络就变了，这台
 * 机器上所有正在打开页面的浏览器都会中断下载（ERR_NETWORK_CHANGED），别人的测试跟着失败。别的系统上容器在
 * 虚拟机里，没有这个问题，也用不了本机的网络。两种都只监听 127.0.0.1。
 */
const sharesNetwork = process.platform === 'linux';

/** 平常用 Docker；`npm run test:bundled` 换成 studio 自带的那份程序，跑同一份测试。 */
export const usesBundled = process.env.TEST_POSTGRES === 'bundled';
export const startPostgres = () => (usesBundled ? startBundled() : startContainer());

/** 用 studio 自带的程序，和装好之后一样只开 Unix socket、同样的排序；另外要密码，有的测试要试密码不对。 */
async function startBundled() {
  const bin = join(await bundledPostgres(), 'bin');
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-pg-'));
  const data = join(directory, 'db');
  const password = randomBytes(16).toString('hex');
  const passwordFile = join(directory, 'password');
  await writeFile(passwordFile, password, { mode: 0o600 });
  const env = { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' };
  await run(
    join(bin, 'initdb'),
    [
      ...['-D', data, '-U', 'postgres', ...LOCALE_OPTIONS],
      ...['--auth-local=scram-sha-256', '--auth-host=reject', `--pwfile=${passwordFile}`],
    ],
    { env },
  );
  const server = spawn(
    join(bin, 'postgres'),
    [
      ...['-D', data, '-k', directory, '-c', 'listen_addresses=', '-c', 'timezone=UTC'],
      ...['-c', 'fsync=off', '-c', 'max_connections=200'],
    ],
    { env, stdio: 'ignore' },
  );
  const exited = once(server, 'exit');
  const stop = async () => {
    server.kill('SIGINT');
    await exited;
    await rm(directory, { recursive: true });
  };
  const connection: TestPostgres = {
    container: null,
    host: directory,
    port: 5432,
    user: 'postgres',
    password,
    database: 'postgres',
  };
  await waitUntilReady(connection);
  return { connection, stop };
}

/** 给 net.connect 用的地址。 */
export const addressOf = ({ host, port }: TestPostgres) =>
  host.startsWith('/') ? { path: `${host}/.s.PGSQL.${port}` } : { host, port };

/**
 * 启动一个临时的真实 PostgreSQL 容器：名字和端口随机，只监听本机，数据放在内存里，停止后自动删除。
 * 以前的测试被强行中断时留下的，先清掉。
 */
async function startContainer() {
  await removeLeftovers();
  const name = `${NAME_PREFIX}${randomBytes(4).toString('hex')}`;
  const owner = await ownerOf(process.pid);
  const password = randomBytes(16).toString('hex');
  const ownPort = sharesNetwork ? await freePort() : null;
  await run(
    'docker',
    [
      ...['run', '--detach', '--rm', '--name', name],
      ...(owner ? ['--label', `${OWNER_LABEL}=${owner}`] : []),
      ...(ownPort ? ['--network', 'host'] : ['--publish', '127.0.0.1::5432']),
      ...['--tmpfs', '/var/lib/postgresql'],
      // 从本机的地址连，这个镜像平常不要密码。
      ...['--env', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256'],
      ...['--env', 'POSTGRES_PASSWORD', IMAGE],
      // 测试数据不需要落盘。
      ...['-c', 'fsync=off', '-c', 'max_connections=200'],
      ...(ownPort ? ['-c', 'listen_addresses=127.0.0.1', '-c', `port=${ownPort}`] : []),
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password } },
  );
  const stop = async () => {
    await run('docker', ['rm', '--force', '--volumes', name]);
  };

  try {
    const port = ownPort ?? (await publishedPort(name));
    const connection: TestPostgres = {
      container: name,
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password,
      database: 'postgres',
    };
    await waitUntilReady(connection);
    return { connection, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function publishedPort(name: string): Promise<number> {
  const { stdout } = await run('docker', ['port', name, '5432/tcp']);
  return Number(stdout.trim().split(':').at(-1));
}

async function waitUntilReady(connection: TestPostgres) {
  const deadline = Date.now() + 60_000;
  while (true) {
    const client = new pg.Client(connection);
    // 初始化时服务会重启一次，连接可能中途断开。
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query('select 1');
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(200);
    } finally {
      await client.end().catch(() => {});
    }
  }
}

/**
 * 让一些连接不再有回应，或恢复。暂停的是 PostgreSQL 里处理这些连接的进程，新连接不受影响。
 */
export async function setBackendsFrozen(container: string | null, pids: number[], frozen: boolean) {
  if (container === null) {
    for (const pid of pids) process.kill(pid, frozen ? 'SIGSTOP' : 'SIGCONT');
    return;
  }
  const signal = frozen ? '-STOP' : '-CONT';
  await run('docker', ['exec', container, 'kill', signal, ...pids.map(String)]);
}

/** 传给子进程的连接参数。 */
export function postgresEnv(connection: TestPostgres) {
  return {
    PGHOST: connection.host,
    PGPORT: String(connection.port),
    PGUSER: connection.user,
    PGPASSWORD: connection.password,
    PGDATABASE: connection.database,
  };
}
