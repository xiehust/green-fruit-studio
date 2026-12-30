import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPool } from '@green-fruit/db';
import { createDiskMediaStore } from '@green-fruit/media';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { afterEach, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { ORIGIN, startStudio } from '../../../test/support/studio.ts';
import { buildApp } from '../src/app.ts';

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
  const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
  const server = spawn(process.execPath, ['apps/api/src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(connection),
      PORT: String(port),
      SESSION_SECRET: 's'.repeat(32),
      MEDIA_DIR: mediaDirectory,
    },
  });
  const exited = once(server, 'close');
  cleanups.push(async () => {
    server.kill('SIGKILL');
    await exited;
    await rm(mediaDirectory, { recursive: true });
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

test('数据库卡住、连接没有回应时，健康检查约 3 秒内返回 503', async () => {
  // 能连上，但从不回答，和数据库卡住时一样。
  const sockets: Socket[] = [];
  const stuck = createServer((socket) => {
    socket.on('error', () => {});
    sockets.push(socket);
  }).listen(0, '127.0.0.1');
  await once(stuck, 'listening');
  const { port } = stuck.address() as AddressInfo;
  const pool = createPool(
    { host: '127.0.0.1', port, user: 'x', password: 'x', database: 'x' },
    () => {},
  );
  const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
  const app = await buildApp({
    pool,
    media: await createDiskMediaStore(mediaDirectory),
    webRoot: '/nonexistent',
    config: {
      sessionSecret: 's'.repeat(32),
      appOrigin: ORIGIN,
      trustedProxies: [],
      needsSignIn: true,
      models: modelRuntimeFromEnv({}),
      hasAgentDoor: false,
    },
    logStream: { write: () => {} },
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    stuck.close();
    await app.close();
    await pool.end();
    await rm(mediaDirectory, { recursive: true });
  });

  const start = performance.now();
  const response = await app.inject('/api/health');
  expect(response.statusCode).toBe(503);
  expect(performance.now() - start).toBeLessThan(4000);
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

test('关于：要登录才能看，只列出这一份里真的有的许可证', async () => {
  const webRoot = await mkdtemp(join(tmpdir(), 'green-fruit-web-'));
  cleanups.push(() => rm(webRoot, { recursive: true }));
  await mkdir(join(webRoot, 'licenses'));
  await writeFile(join(webRoot, 'index.html'), '');
  for (const name of ['third-party.txt', 'studio.txt', 'unknown.txt']) {
    await writeFile(join(webRoot, 'licenses', name), `${name} 的原文`);
  }
  const studio = await startStudio({ webRoot });
  cleanups.push(() => studio.stop());
  expect((await studio.app.inject('/api/about')).statusCode).toBe(401);

  const member = await studio.signedIn('reader', 'member');
  expect((await member.send('GET', '/api/about')).json()).toEqual({
    version: null,
    licenses: ['studio.txt', 'third-party.txt'],
  });
  const text = await member.send('GET', '/licenses/third-party.txt');
  expect(text.headers['content-type']).toBe('text/plain; charset=utf-8');
  expect(text.body).toBe('third-party.txt 的原文');
});

test('界面文件：浏览器支持时发压缩好的；文件名带指纹的一直缓存，其余的每次核对', async () => {
  const webRoot = await mkdtemp(join(tmpdir(), 'green-fruit-web-'));
  cleanups.push(() => rm(webRoot, { recursive: true }));
  await mkdir(join(webRoot, 'assets'));
  const files = {
    'index.html': '<div id="root"></div>',
    'theme.js': '// 颜色',
    'assets/index-abc123.js': '// 原文',
    'assets/index-abc123.js.br': '假装压缩过',
  };
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(webRoot, name), content);
  }
  const studio = await startStudio({ webRoot });
  cleanups.push(() => studio.stop());
  const get = async (url: string, encoding?: string) => {
    const response = await studio.app.inject({
      url,
      headers: encoding ? { 'accept-encoding': encoding } : {},
    });
    const { 'content-encoding': encoded, 'cache-control': cache, vary } = response.headers;
    return { status: response.statusCode, body: response.body, encoded, cache, vary };
  };
  const forever = 'private, max-age=31536000, immutable';
  expect(await get('/assets/index-abc123.js', 'gzip, br')).toEqual({
    status: 200,
    body: '假装压缩过',
    encoded: 'br',
    cache: forever,
    vary: expect.stringMatching(/accept-encoding/i),
  });
  expect(await get('/assets/index-abc123.js')).toMatchObject({
    body: '// 原文',
    encoded: undefined,
    cache: forever,
  });
  // 换了版本之后，浏览器要马上知道，所以这些不能一直缓存。
  for (const url of ['/', '/theme.js', '/works/any-page']) {
    expect(await get(url, 'br')).toMatchObject({ status: 200, cache: 'private, no-cache' });
  }
  // 旧页面要的脚本更新之后就没有了。不能返回页面的内容，也不能让浏览器记住没有。
  for (const url of ['/assets/index-000000.js', '/assets/gone.css?v=1', '/assets/']) {
    const { body, ...answer } = await get(url, 'br');
    expect([url, answer]).toMatchObject([url, { status: 404, cache: 'no-store' }]);
    expect(body).not.toContain('<div');
  }
});
