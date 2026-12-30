import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { EpisodeProgress, Work, WorkEpisodes, WorkJobs } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { PASSWORD, type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { settingsClient } from '../../api/test/support.ts';

vi.setConfig({ testTimeout: 120_000 });
let studio: Studio;
beforeEach(async () => {
  studio = await startStudio();
});
afterEach(() => studio.stop());

async function createDemo(username = 'owner', password = PASSWORD) {
  const { scripts } = (await import('../../../package.json', { with: { type: 'json' } })).default;
  // 和 npm run demo:create 用同一个脚本，但不读 .env。
  const script = scripts['demo:create'].split(' ').at(-1) as string;
  const child = spawn(process.execPath, [script, '--username', username], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(studio.connection),
      MEDIA_DIR: studio.mediaDirectory,
    },
  });
  child.stdin.end(password);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk;
    });
  }
  const [code] = await once(child, 'close');
  return { code, output };
}
const countRows = async () => {
  const counts: Record<string, number> = {};
  for (const table of ['users', 'works', 'characters', 'jobs', 'media_files'] as const) {
    counts[table] = (await studio.db.selectFrom(table).selectAll().execute()).length;
  }
  return counts;
};

const MADE = {
  '示例：码头清晨': [
    ['selected', false],
    ['selected', false],
    ['not_generated', true],
  ],
  '示例：雨夜站台': [
    ['selected', false],
    ['to_select', false],
    ['expired', false],
    ['not_generated', false],
    ['no_speech', false],
    ['incomplete', false],
  ],
};
async function reader() {
  const client = studio.browser();
  expect((await client.signIn('owner')).statusCode).toBe(200);
  return async <T>(url: string): Promise<T> => (await client.send('GET', url)).json();
}
/** 每部作品的镜头各做到哪一步，有没有要人处理的。 */
async function progress() {
  const read = await reader();
  const entries = (await read<Work[]>('/api/works')).map(async (work) => {
    const { episodes } = await read<WorkEpisodes>(`/api/works/${work.id}/episodes`);
    if (!episodes[0]) return [work.name, []];
    const { shots } = await read<EpisodeProgress>(`/api/episodes/${episodes[0].id}/progress`);
    return [work.name, shots.map((shot) => [shot.stage, shot.attentionJobId !== null])];
  });
  return Object.fromEntries(await Promise.all(entries));
}
async function expectSamples() {
  const read = await reader();
  const works = (await read<Work[]>('/api/works')).sort((a, b) => a.name.localeCompare(b.name));
  expect(works.map((work) => [work.name, work.aspectRatio, work.styleType])).toEqual([
    ['示例：码头清晨', '16:9', 'realistic'],
    ['示例：雨夜站台', '9:16', 'anime'],
  ]);
  expect(await progress()).toEqual(MADE);
  for (const work of works) {
    const { jobs, budget } = await read<WorkJobs>(`/api/works/${work.id}/jobs`);
    expect(jobs.every((job) => job.simulated)).toBe(true);
    expect(budget.spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  }
}

test('在空的数据库里建好两部示例作品，各个镜头停在不同的进度；再执行一次会拒绝', async () => {
  expect(await createDemo()).toMatchObject({ code: 0 });
  await expectSamples();

  const before = await countRows();
  const again = await createDemo();
  expect(again.code).toBe(1);
  expect(again.output).toContain('已经有作品');
  expect(await countRows()).toEqual(before);
});

test('网页上点一下就建好：不用密码，成员不能建，正在建、有作品时不再建', async () => {
  const worker = await startWorker(studio, { stepMs: 50 });
  try {
    const member = await studio.signedIn('helper', 'member');
    expect((await member.send('POST', '/api/samples')).statusCode).toBe(403);
    const owner = await studio.signedIn('owner', 'admin');
    const [first, second] = await Promise.all([
      owner.send('POST', '/api/samples'),
      owner.send('POST', '/api/samples'),
    ]);
    expect([first.statusCode, second.statusCode].toSorted()).toEqual([201, 409]);
    await expect.poll(progress, { timeout: 60_000, interval: 500 }).toEqual(MADE);
    await expectSamples();
    const again = await owner.send('POST', '/api/samples');
    expect([again.statusCode, again.json().message]).toEqual([
      409,
      expect.stringContaining('已经有作品了'),
    ]);
  } finally {
    await worker.stop();
  }
});

test('已有作品的数据库里什么都不写，连账号也不建', async () => {
  const me = settingsClient(await studio.signedIn('someone', 'admin'));
  await me.newWork();
  const before = await countRows();
  const result = await createDemo('newcomer');
  expect(result.code).toBe(1);
  expect(result.output).toContain('没有写入任何内容');
  expect(await countRows()).toEqual(before);
});

test('已经建过管理员时用它登录；密码不对、不是管理员、没有这个用户都拒绝', async () => {
  await studio.addAccount('owner', 'admin');
  await studio.addAccount('helper', 'member');
  const before = await countRows();
  for (const [username, password, reason] of [
    ['owner', 'wrong password value', '用户名或密码'],
    ['helper', PASSWORD, '要用管理员账号'],
    ['nobody', PASSWORD, '没有用户 nobody'],
  ] as const) {
    const { code, output } = await createDemo(username, password);
    expect([code, output]).toEqual([1, expect.stringContaining(reason)]);
    expect(output).not.toContain(password);
  }
  expect(await countRows()).toEqual(before);
});
