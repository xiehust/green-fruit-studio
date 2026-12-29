import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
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
 * 在 Linux 上，容器直接用本机的网络。平常的办法会给每个容器建一块网卡，启动和停止时本机的网络就变了，这台
 * 机器上所有正在打开页面的浏览器都会中断下载（ERR_NETWORK_CHANGED），别人的测试跟着失败。别的系统上容器在
 * 虚拟机里，没有这个问题，也用不了本机的网络。两种都只监听 127.0.0.1。
 */
const sharesNetwork = process.platform === 'linux';

/** 问系统要一个现在没有人用的端口。 */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/**
 * 启动一个临时的真实 PostgreSQL 容器：名字和端口随机，只监听本机，数据放在内存里，停止后自动删除。
 * 以前的测试被强行中断时留下的，先清掉。
 */
export async function startPostgres() {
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
export async function setBackendsFrozen(container: string, pids: number[], frozen: boolean) {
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
