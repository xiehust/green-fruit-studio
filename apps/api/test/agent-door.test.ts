import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { openDoor } from '../src/agent/door.ts';

let studio: Studio;
let directory: string;
beforeAll(async () => {
  studio = await startStudio();
  await studio.addAccount('owner', 'admin');
  directory = await mkdtemp(join(tmpdir(), 'gf-door-'));
});
afterAll(async () => {
  await studio.stop();
  await rm(directory, { recursive: true });
});

const open = (path: string) =>
  openDoor({ path, agent: studio.app.agentService, log: studio.app.log });

async function send(socketPath: string, method: string, path: string, body?: object) {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; text: string }>();
  const sent = request(
    { socketPath, method, path, headers: { 'content-type': 'application/json' } },
    (response) =>
      text(response).then(
        (content) => resolve({ status: response.statusCode ?? 0, text: content }),
        reject,
      ),
  );
  sent.on('error', reject);
  sent.end(body && JSON.stringify(body));
  return promise;
}

test('目录别的用户也能进时不开；上次留下的 socket 能换掉，别的文件不碰', async () => {
  const path = join(directory, 'agent.sock');
  for (const mode of [0o755, 0o710, 0o701]) {
    await chmod(directory, mode);
    await expect(open(path)).rejects.toThrow('别的用户也能进');
  }
  await chmod(directory, 0o700);
  const first = await open(path);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  // 像断电一样，没有关就又打开。
  const second = await open(path);
  expect((await send(path, 'GET', '/tools')).status).toBe(200);
  await second.close();
  await first.close();

  await writeFile(path, '别的东西');
  await expect(open(path)).rejects.toThrow('已经有一个别的文件');
  await rm(path);
});

test('门里面只有列出工具和调用工具，不能直接用接口；没有连上来的不能调用', async () => {
  const path = join(directory, 'agent.sock');
  const door = await open(path);
  try {
    for (const [method, url] of [
      ['GET', '/api/works'],
      ['GET', '/api/providers'],
      ['POST', '/api/agent/resume'],
      ['GET', '/'],
    ] as const) {
      expect([
        url,
        (await send(path, method, url, method === 'POST' ? {} : undefined)).status,
      ]).toEqual([url, 404]);
    }
    const call = { callId: crypto.randomUUID(), input: {} };
    const stranger = await send(path, 'POST', '/tools/list_works', {
      ...call,
      sessionId: crypto.randomUUID(),
    });
    expect(stranger.status).toBe(404);
  } finally {
    await door.close();
  }
});
