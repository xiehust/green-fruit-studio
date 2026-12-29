import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { addressOf, postgresEnv, type TestPostgres } from '../../../test/support/postgres.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function startServer(connection: TestPostgres) {
  const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
  const server = spawn(process.execPath, ['apps/api/src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(connection),
      PORT: String(await freePort()),
      SESSION_SECRET: 's'.repeat(32),
      MEDIA_DIR: mediaDirectory,
    },
  });
  let output = '';
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk;
    });
  }
  const exited = once(server, 'close');
  cleanups.push(async () => {
    server.kill('SIGKILL');
    await exited;
    await rm(mediaDirectory, { recursive: true });
  });
  return { server, exited, output: () => output };
}

/** 挡在数据库前面。有人连接时先不接通，直到 open。 */
async function startGate(target: TestPostgres) {
  const opened = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const gate = createServer(async (socket) => {
    socket.on('error', () => {});
    reached.resolve();
    await opened.promise;
    const database = connect(addressOf(target));
    database.on('error', () => socket.destroy());
    socket.on('close', () => database.destroy());
    socket.pipe(database).pipe(socket);
  }).listen(0, '127.0.0.1');
  await once(gate, 'listening');
  cleanups.push(() => gate.close());
  const { port } = gate.address() as AddressInfo;
  return {
    connection: { ...target, host: '127.0.0.1', port },
    reached: reached.promise,
    open: opened.resolve,
  };
}

test('启动到一半时要求停止：不再开始监听，正常退出', async () => {
  const { connection, pool } = await createTestDatabase();
  await pool.end();
  const gate = await startGate(connection);
  const { server, exited, output } = await startServer(gate.connection);
  await gate.reached;
  // 和 Ctrl+C 一样，终端、npm 和 concurrently 会各发一次。
  server.kill('SIGINT');
  server.kill('SIGTERM');
  gate.open();
  expect(await exited, output()).toEqual([0, null]);
  expect(output()).not.toContain('Server listening');
});

test('还在等数据库启动时要求停止，不用等到超时', async () => {
  const { connection, pool } = await createTestDatabase();
  await pool.end();
  const { server, exited, output } = await startServer({
    ...connection,
    host: '127.0.0.1',
    port: await freePort(),
  });
  await expect.poll(output, { timeout: 15_000 }).toContain('正在等它启动');
  server.kill('SIGTERM');
  expect(await exited, output()).toEqual([0, null]);
});
