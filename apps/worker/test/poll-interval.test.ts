import { transitions } from '@green-fruit/jobs';
import { RateLimitedError, type VideoVendor } from '@green-fruit/models';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from '../../api/test/support.ts';
import type { Context } from '../src/context.ts';
import { pollVideo } from '../src/video.ts';

let studio: Studio;
beforeEach(async () => {
  studio = await startStudio();
});
afterEach(() => studio.stop());

/** 查完一次之后，隔多少秒再查，以及算失败了几次。 */
async function secondsUntilNext(jobs: number, vendor: Partial<VideoVendor>, waitedMs = 0) {
  const { db, media } = studio;
  const me = settingsClient(await studio.signedIn(`owner-${crypto.randomUUID()}`, 'admin'));
  const { shot } = await me.newReadyShot();
  let id = '';
  for (let index = 0; index < jobs; index += 1) {
    ({ id } = await me.submitVideo(shot));
    await transitions.startSubmitting(db, id);
    await transitions.saveProviderJobId(db, id, `number-${id}`);
  }
  const read = () =>
    db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const context = { db, media, retryMs: 1, signal: new AbortController().signal } as Context;
  const before = Date.now();
  const job = await read();
  await pollVideo(context, { ...job, created_at: new Date(Date.now() - waitedMs) }, {
    pollIntervalMs: 10_000,
    query: async () => ({ status: 'running' }),
    ...vendor,
  } as VideoVendor);
  const after = await read();
  return { seconds: (after.next_attempt_at.getTime() - before) / 1000, attempts: after.attempts };
}
/** 会随机多等两成以内，免得总是一起查。 */
const about = (seconds: number) => ({
  seconds: expect.toSatisfy((value: number) => value > seconds - 1 && value < seconds * 1.2 + 2),
});

test('任务多时拉开间隔，总共不超过供应商每分钟的上限', async () => {
  expect(await secondsUntilNext(1, { queriesPerMinute: 20 })).toMatchObject(about(10));
  // 共 6 个，每分钟 16 次，每个要隔 22.5 秒。
  expect(await secondsUntilNext(5, { queriesPerMinute: 20 })).toMatchObject(about(22.5));
});

test('批量等得越久查得越少，但有上限', async () => {
  const slow = { pollIntervalMs: 30_000, slowestPollMs: 300_000 };
  expect(await secondsUntilNext(1, slow)).toMatchObject(about(30));
  expect(await secondsUntilNext(1, slow, 60 * 60_000)).toMatchObject(about(180));
  expect(await secondsUntilNext(1, slow, 48 * 60 * 60_000)).toMatchObject(about(300));
});

test('查询失败后不比平常查得更勤；被限流时更慢，也不算任务失败', async () => {
  const failing = (error: Error) => ({
    pollIntervalMs: 30_000,
    query: async () => {
      throw error;
    },
  });
  expect(await secondsUntilNext(1, failing(new Error('503')))).toMatchObject({
    ...about(30),
    attempts: 1,
  });
  expect(await secondsUntilNext(1, failing(new RateLimitedError('429')))).toMatchObject({
    ...about(60),
    attempts: 0,
  });
});
