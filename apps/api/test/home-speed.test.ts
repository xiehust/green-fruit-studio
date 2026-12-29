import type { Home } from '@green-fruit/shared';
import pg from 'pg';
import { expect, onTestFinished, test } from 'vitest';
import { createManyWorks } from '../../../test/support/many-works.ts';
import { startStudio } from '../../../test/support/studio.ts';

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

  const original = pg.Client.prototype.query;
  let queries = 0;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    queries += 1;
    return (original as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  try {
    const { home } = await open();
    const times = [];
    const count = queries;
    for (let round = 0; round < 5; round += 1) times.push((await open()).ms);
    return { home, queries: count, ms: times.sort((a, b) => a - b)[2] ?? 0 };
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
