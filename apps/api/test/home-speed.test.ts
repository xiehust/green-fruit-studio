import type { EpisodeProgress, Home } from '@green-fruit/shared';
import pg from 'pg';
import { expect, onTestFinished, test } from 'vitest';
import { createManyWorks } from '../../../test/support/many-works.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

const SMALL = { works: 2, episodes: 1, shots: 4 };
const LARGE = { works: 50, episodes: 3, shots: 20 };
/**
 * 开发机上约 260 毫秒，要求是 300 毫秒以内。CI 的机器慢得多，而且同时在跑别的，所以这里放宽；
 * 真正防止变慢的，是下面对查询次数的检查。
 */
const LIMIT_MS = 1500;

/** 打开一次首页，数一共查了几次数据库、用了多久。 */
async function measure(size: typeof SMALL) {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const me = await studio.signedIn('owner', 'admin');
  await createManyWorks(studio.db, size);
  const open = async () => {
    const start = performance.now();
    const response = await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z');
    expect(response.statusCode).toBe(200);
    return { ms: performance.now() - start, home: response.json<Home>() };
  };
  await open();

  let home: Home | undefined;
  const queries = await countQueries(async () => {
    home = (await open()).home;
  });
  const times = [];
  for (let round = 0; round < 5; round += 1) times.push((await open()).ms);
  return { home: home as unknown as Home, queries, ms: times.sort((a, b) => a - b)[2] ?? 0 };
}

async function countQueries(work: () => Promise<unknown>): Promise<number> {
  const original = pg.Client.prototype.query;
  let queries = 0;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    queries += 1;
    return (original as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  try {
    await work();
    return queries;
  } finally {
    pg.Client.prototype.query = original;
  }
}

test('50 部作品、3000 个镜头时，首页仍然很快，查询次数和只有 2 部时一样', {
  timeout: 90_000,
}, async () => {
  const small = await measure(SMALL);
  const large = await measure(LARGE);
  expect(large.home.works).toHaveLength(LARGE.works);
  expect(large.home.works[0]?.position).toMatchObject({ shots: 20, selected: expect.any(Number) });
  expect(large.home.todos.total).toBeGreaterThan(100);
  expect(large.queries).toBe(small.queries);
  expect(large.ms).toBeLessThan(LIMIT_MS);
});

test('用真实的视频模型时，还没有生成的镜头再多，看进度的查询次数也一样', async () => {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const me = settingsClient(await studio.signedIn('owner', 'admin'));
  const { work, scene, episode, character, look } = await me.newReadyShot();
  await studio.db
    .updateTable('works')
    .set({ video_model: 'magi-2' })
    .where('id', '=', work.id)
    .execute();
  const shots = async () => {
    const response = await me.send('GET', `/api/episodes/${episode.id}/progress`);
    return response.json<EpisodeProgress>().shots;
  };
  const few = await countQueries(shots);
  for (let count = 0; count < 5; count += 1) {
    await me.saveShot(await me.newShot(scene.id), {
      cast: [{ characterId: character.id, lookId: look.id }],
      action: '抬头',
    });
  }
  expect(await countQueries(shots)).toBe(few);
  // 还没有填密钥，每个镜头都写明为什么不能生成。
  const reasons = (await shots()).map((shot) => shot.reasons.join());
  expect(reasons).toHaveLength(6);
  for (const reason of reasons) expect(reason).toContain('没有密钥');
});
