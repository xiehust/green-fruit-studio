import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { openSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { NAME_PREFIX, OWNER_LABEL, ownerOf, removeLeftovers } from './leftovers.ts';

const run = promisify(execFile);

/** 和 compose.yaml 用同一个版本。 */
const IMAGE = 'postgres:18.7-alpine3.25';

export interface TestPostgres {
  /** 容器的名字，用来直接控制里面的进程。 */
  container: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/**
 * 启动一个临时的真实 PostgreSQL 容器：名字和端口随机，只监听本机，数据放在内存里，停止后自动删除。
 * 以前的测试被强行中断时留下的，先清掉。
 */
export async function startPostgres() {
  // 小试：设了 EMBEDDED_PG 就用这个目录里的 PostgreSQL，只开 Unix socket，不用 Docker。
  const native = process.env.EMBEDDED_PG;
  if (!native) return startDocker();
  const home = await mkdtemp(join(tmpdir(), 'gfpg-'));
  const data = join(home, 'db');
  // 有几条测试要经过一个 TCP 转发，或者要密码；用来确认它们失败只是因为没有端口。
  const tcp = process.env.EMBEDDED_TCP === '1';
  const password = randomBytes(16).toString('hex');
  const pwfile = join(home, 'pw');
  await writeFile(pwfile, password, { mode: 0o600 });
  const port = tcp ? await freePort() : 5432;
  const env = { PATH: process.env.PATH, LC_ALL: 'C', ...(process.env.EMBEDDED_TZ ? { TZ: process.env.EMBEDDED_TZ } : {}) };
  const locale = process.env.EMBEDDED_LOCALE
    ? ['--locale-provider=libc', `--locale=${process.env.EMBEDDED_LOCALE}`]
    : ['--locale-provider=builtin', '--locale=C.UTF-8'];
  await run(
    join(native, 'bin/initdb'),
    ['-D', data, '-U', 'postgres', '--encoding=UTF8', ...locale, '--auth-local=trust', `--auth-host=${tcp ? 'scram-sha-256' : 'reject'}`, ...(tcp ? [`--pwfile=${pwfile}`] : [])],
    { env },
  );
  const server = spawn(
    join(native, 'bin/postgres'),
    ['-D', data, '-k', home, '-p', String(port), '-c', `listen_addresses=${tcp ? '127.0.0.1' : ''}`, '-c', 'unix_socket_permissions=0700', '-c', 'fsync=off', '-c', 'max_connections=200'],
    { env, stdio: ['ignore', 'ignore', openSync(process.env.EMBEDDED_LOG ?? '/dev/null', 'a')] },
  );
  const stop = async () => {
    const done = once(server, 'exit');
    server.kill('SIGINT');
    await done;
    await rm(home, { recursive: true });
  };
  const connection: TestPostgres = {
    container: 'embedded', host: tcp ? '127.0.0.1' : home, port, user: 'postgres', password, database: 'postgres',
  };
  await waitUntilReady(connection);
  const client = new pg.Client(connection);
  await client.connect();
  const { rows } = await client.query(
    "select version(), current_setting('TimeZone') tz, datcollate, datlocprovider from pg_database where datname = 'postgres'",
  );
  console.log('小试用的数据库', rows[0]);
  await client.end();
  return { connection, stop };
}

async function startDocker() {
  await removeLeftovers();
  const name = `${NAME_PREFIX}${randomBytes(4).toString('hex')}`;
  const owner = await ownerOf(process.pid);
  const password = randomBytes(16).toString('hex');
  await run(
    'docker',
    [
      ...['run', '--detach', '--rm', '--name', name],
      ...(owner ? ['--label', `${OWNER_LABEL}=${owner}`] : []),
      ...['--publish', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql'],
      ...['--env', 'POSTGRES_PASSWORD', IMAGE],
      // 测试数据不需要落盘。
      ...['-c', 'fsync=off', '-c', 'max_connections=200'],
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password } },
  );
  const stop = async () => {
    await run('docker', ['rm', '--force', '--volumes', name]);
  };

  try {
    const { stdout } = await run('docker', ['port', name, '5432/tcp']);
    const port = Number(stdout.trim().split(':').at(-1));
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

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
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
export async function setBackendsFrozen(container: string, pids: number[], frozen: boolean) {
  const signal = frozen ? '-STOP' : '-CONT';
  if (container === 'embedded') {
    await run('kill', [signal, ...pids.map(String)]);
    return;
  }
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
