import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { startStudio } from '../../../test/support/studio.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

const canConnect = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, timeout: 2000 });
    const finish = (connected: boolean) => {
      socket.destroy();
      resolve(connected);
    };
    socket.on('connect', () => finish(true));
    socket.on('error', () => finish(false));
    socket.on('timeout', () => finish(false));
  });

test('服务进程默认只在 127.0.0.1 上监听，收到 SIGTERM 后正常退出', async () => {
  const { connection, pool } = await createTestDatabase();
  await pool.end();
  const port = await freePort();
  const server = spawn(process.execPath, ['apps/api/src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(connection),
      PORT: String(port),
      SESSION_SECRET: 's'.repeat(32),
    },
  });
  const exited = once(server, 'close');
  cleanups.push(async () => {
    server.kill('SIGKILL');
    await exited;
  });
  let output = '';
  const listening = new Promise<void>((resolve) => {
    server.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('Server listening')) resolve();
    });
  });
  await Promise.race([
    listening,
    exited.then(() => Promise.reject(new Error(`没有启动：${output}`))),
  ]);

  expect(await canConnect('127.0.0.1', port)).toBe(true);
  // Linux 上整个 127.0.0.0/8 都指向本机：监听所有网卡时，这个地址也能连上。
  expect(await canConnect('127.0.0.2', port)).toBe(false);
  // 启动日志里的地址来自实际监听的套接字，监听所有网卡时会多出别的地址。
  const addresses = output.match(/Server listening at http:\/\/[^"\s]+/g);
  expect(addresses).toEqual([`Server listening at http://127.0.0.1:${port}`]);

  server.kill('SIGTERM');
  expect(await exited).toEqual([0, null]);
});

test('健康检查反映数据库是否可用，不透露原因', async () => {
  const studio = await startStudio();
  cleanups.push(() => studio.stop());
  const check = async () => {
    const response = await studio.app.inject('/api/health');
    return [response.statusCode, response.json()];
  };
  expect(await check()).toEqual([200, { status: 'ok' }]);
  await studio.setDatabaseAvailable(false);
  expect(await check()).toEqual([503, { status: 'unavailable' }]);
  await studio.setDatabaseAvailable(true);
  expect(await check()).toEqual([200, { status: 'ok' }]);
  expect(studio.logs.join('')).toContain('数据库不可用');
});

test('出错时不把细节返回给用户，日志里也没有数据库错误带出的整行数据', async () => {
  const studio = await startStudio();
  cleanups.push(() => studio.stop());
  // 用户名必须小写，数据库会报错，并在详情里列出整行，包括密码哈希。
  studio.app.get('/api/broken', async () => {
    await studio.db
      .insertInto('users')
      .values({ username: 'UPPER', password_hash: 'hash-to-keep-secret', role: 'member' })
      .execute();
  });
  const member = await studio.signedIn('unlucky', 'member');
  const response = await member.send('GET', '/api/broken');
  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: 'internal', message: '服务器出错，请稍后再试' });

  const logs = studio.logs.join('');
  expect(logs).toContain('users_username_check');
  expect(logs).not.toContain('hash-to-keep-secret');
});

test('页面限制只能加载自己的脚本、不能被嵌入；接口数据不缓存', async () => {
  const studio = await startStudio({ webRoot: import.meta.dirname });
  cleanups.push(() => studio.stop());
  const page = await studio.app.inject('/server.test.ts');
  expect(page.statusCode).toBe(200);
  const policy = String(page.headers['content-security-policy']);
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toContain('unsafe-inline');

  const member = await studio.signedIn('cached', 'member');
  const works = await member.send('GET', '/api/works');
  expect(works.headers['cache-control']).toBe('no-store');
});
