import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { EpisodeProgress, Work, WorkEpisodes, WorkJobs } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { PASSWORD, type Studio, startStudio } from '../../../test/support/studio.ts';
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

test('在空的数据库里建好两部示例作品，各个镜头停在不同的进度；再执行一次会拒绝', async () => {
  expect(await createDemo()).toMatchObject({ code: 0 });
  const client = studio.browser();
  expect((await client.signIn('owner')).statusCode).toBe(200);
  const read = async <T>(url: string): Promise<T> => (await client.send('GET', url)).json();

  const works = (await read<Work[]>('/api/works')).sort((a, b) => a.name.localeCompare(b.name));
  expect(works.map((work) => [work.name, work.aspectRatio, work.styleType])).toEqual([
    ['示例：码头清晨', '16:9', 'realistic'],
    ['示例：雨夜站台', '9:16', 'anime'],
  ]);
  const progressOf = async (work: Work | undefined) => {
    const { episodes } = await read<WorkEpisodes>(`/api/works/${work?.id}/episodes`);
    const { shots } = await read<EpisodeProgress>(`/api/episodes/${episodes[0]?.id}/progress`);
    return shots.map((shot) => [shot.stage, shot.attentionJobId !== null]);
  };
  expect(await progressOf(works[0])).toEqual([
    ['selected', false],
    ['selected', false],
    ['not_generated', true],
  ]);
  expect(await progressOf(works[1])).toEqual([
    ['selected', false],
    ['to_select', false],
    ['expired', false],
    ['not_generated', false],
    ['no_speech', false],
    ['incomplete', false],
  ]);
  for (const work of works) {
    const { jobs, budget } = await read<WorkJobs>(`/api/works/${work.id}/jobs`);
    expect(jobs.every((job) => job.simulated)).toBe(true);
    expect(budget.spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  }

  const before = await countRows();
  const again = await createDemo();
  expect(again.code).toBe(1);
  expect(again.output).toContain('已经有作品');
  expect(await countRows()).toEqual(before);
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
