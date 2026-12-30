import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runFfmpeg } from '@green-fruit/media';
import type { Job } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { cleanMedia } from '../../api/src/clean-media.ts';
import { mediaFiles } from '../../api/test/support.ts';
import {
  cut,
  me,
  received,
  speakOne,
  start,
  studio,
  studioForEachTest,
  wait,
} from './results-support.ts';

/** 收到了、但是没有通过检查的内容：留着哪一份，人看过之后怎样决定。做法和 results.test.ts 一样。 */
studioForEachTest();

/** 供应商说的大小或时长不对，其实是完整的。 */
async function rejectedBy(kind: Job['kind']) {
  if (kind === 'video') {
    const { shot } = await me.newReadyShot();
    return { shot, job: await wait(await me.submitVideo(shot, 'check_fails'), 'download_failed') };
  }
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const [job] = (await me.speak(shot.id, 'check_fails')).jobs as [Job];
  return { shot, job: await wait(job, 'download_failed') };
}
const decide = (job: Job, body: object) =>
  me.send('POST', `/api/jobs/${job.id}/received`, { body });
const receivedOf = (job: Job) => job.received ?? expect.fail('没有留下能播放的内容');

test.each([
  ['video', 'video/mp4', 250],
  ['speech', 'audio/wav', 1],
] as const)(
  '%s 完整却通不过检查：人能播放，确认能用后照常完成，花费不变',
  async (kind, type, cents) => {
    start();
    const { shot, job } = await rejectedBy(kind);
    const { mediaId, contentType, durationMs } = receivedOf(job);
    expect(contentType).toBe(type);
    expect(durationMs).toBeGreaterThan(500);
    // 播放器按需要一段一段地读。
    const played = await me.send('GET', `/api/jobs/${job.id}/received/${mediaId}`);
    expect([played.statusCode, played.headers['content-type']]).toEqual([200, type]);
    // 还不是正式的结果。
    expect((await me.send('GET', `/api/media/${mediaId}`)).statusCode).toBe(404);

    // 清理时不删；确认的必须是播放过的那一份。
    const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
    await cleanMedia(studio.db, studio.media, { remove: true, now: later });
    const other = await decide(job, { action: 'accept', mediaId: crypto.randomUUID() });
    expect([other.statusCode, other.json().error]).toEqual([409, 'job_moved_on']);
    expect((await me.readJob(job.id)).status).toBe('download_failed');

    const done = (await decide(job, { action: 'accept', mediaId })).json() as Job;
    expect(done).toMatchObject({ status: 'succeeded', costCents: cents, costState: 'settled' });
    expect(done).toMatchObject({ problem: '', received: null, result: { mediaId, durationMs } });
    expect(done.events.at(-1)).toMatchObject({ by: 'owner' });
    expect(done.events.at(-1)?.message).toContain('确认能用');
    expect((await me.send('GET', `/api/media/${mediaId}`)).statusCode).toBe(200);
    expect(await received()).toEqual([]);
    if (kind === 'speech') {
      expect((await me.shotJobs(shot.id)).lines[0]).toMatchObject({
        pending: false,
        take: { mediaId },
      });
    }
    // 没收到回答时再点一次，不算出错。
    expect((await decide(job, { action: 'accept', mediaId })).statusCode).toBe(200);
    expect((await decide(job, { action: 'give_up' })).statusCode).toBe(409);
  },
);

test.each([
  ['video', 250],
  ['speech', 1],
] as const)('%s 确认不能用：结束，花费照记，留下记录和内容，可以重新生成', async (kind, cents) => {
  start();
  const { shot, job } = await rejectedBy(kind);
  const { mediaId } = receivedOf(job);
  const ended = (await decide(job, { action: 'give_up' })).json() as Job;
  expect(ended).toMatchObject({ status: 'failed', costCents: cents, costState: 'settled' });
  expect(ended.events.at(-1)).toMatchObject({ by: 'owner' });
  expect(ended.events.at(-1)?.message).toContain('照记');
  expect(await received()).toHaveLength(1);
  expect((await decide(job, { action: 'accept', mediaId })).statusCode).toBe(409);

  const again =
    kind === 'video'
      ? await me.submitVideo(shot)
      : ((await me.speak(shot.id)).jobs.find(({ status }) => status !== 'failed') as Job);
  await wait(again, 'succeeded');
  expect((await me.shotJobs(shot.id)).spending.simulated.settledCents).toBe(cents * 2);
});

/**
 * 时长和大小都不变，但中间有一处坏了。坏的地方要跨过好几帧：只坏一帧里的几十个字节时，
 * 解码器可能照样解得出来，不报错。
 */
async function damage(content: Readable) {
  const all = Buffer.concat(await content.toArray());
  const at = Math.floor(all.length * 0.6);
  all.fill(0xff, at, at + 8192);
  return Readable.from([all]);
}
const VERSIONS: Record<string, (content: Readable) => Readable | Promise<Readable>> = {
  完整: (content) => content,
  缺一截: (content) => cut(content, 0.85),
  坏了一处: damage,
  打不开: () => Readable.from([Buffer.from('<html>链接已过期</html>')]),
};

test.each([
  ['完整', '缺一截', '完整'],
  ['缺一截', '完整', '完整'],
  ['完整', '打不开', '完整'],
  ['打不开', '完整', '完整'],
  ['完整', '坏了一处', '完整'],
  ['坏了一处', '完整', '完整'],
  ['坏了一处', '缺一截', '坏了一处'],
  ['缺一截', '坏了一处', '坏了一处'],
  // 分不出好坏时不换，人正在看的那一份就不会突然没有了。
  ['完整', '完整', '完整'],
  ['缺一截', '打不开', '缺一截'],
])('先收到%s的、再收到%s的：留下%s的，另一份删掉', async (first, second, better) => {
  const { shot } = await me.newReadyShot();
  let version = first;
  const sizes = new Map<string, number>();
  start({
    video: (real) => ({
      download: async (...args) => {
        const { content } = await real.download(...args);
        const bytes = Buffer.concat(
          await (await (VERSIONS[version] as (typeof VERSIONS)[string])(content)).toArray(),
        );
        sizes.set(version, bytes.length);
        // 供应商说的大小总是不对，所以完整的也通不过检查。
        return { content: Readable.from([bytes]), bytes: bytes.length + 1 };
      },
    }),
  });
  const job = await wait(await me.submitVideo(shot), 'download_failed');
  const [before] = await received();
  version = second;
  await me.post(`/api/jobs/${job.id}/retry-download`);
  const latest = await wait(job, 'download_failed');
  const [kept, ...more] = await received();
  expect(more).toEqual([]);
  expect(kept?.media_id === before?.media_id).toBe(better === first);
  // 留下的那份还在磁盘上、能播放，没留下的已经删掉。
  const records = await studio.db.selectFrom('media_files').select('id').execute();
  expect((await mediaFiles(studio)).sort()).toEqual(
    [...records.map(({ id }) => id), kept?.media_id].sort(),
  );
  const { mediaId } = receivedOf(latest);
  const played = await me.send('GET', `/api/jobs/${job.id}/received/${mediaId}`);
  expect(played.rawPayload).toHaveLength(sizes.get(better) ?? 0);
  // 换成了更好的之后，先前看过的那一份不能再确认。
  if (better !== first && first !== '打不开') {
    const stale = await decide(job, { action: 'accept', mediaId: before?.media_id });
    expect(stale.statusCode).toBe(409);
  }
  expect((await decide(job, { action: 'accept', mediaId })).statusCode).toBe(200);
});

test('收到的打不开，或者什么都没收到：不能确认能用，但能结束', async () => {
  const { shot } = await me.newReadyShot();
  let broken = true;
  start({
    video: () => ({
      download: async () => {
        if (broken) return { content: Readable.from([Buffer.from('<html>')]), bytes: null };
        throw new Error('连不上');
      },
    }),
  });
  for (const isBroken of [true, false]) {
    broken = isBroken;
    const job = await wait(await me.submitVideo(shot), 'download_failed');
    expect(job.received).toBeNull();
    const [row] = await studio.db
      .selectFrom('received_results')
      .select('media_id')
      .where('job_id', '=', job.id)
      .execute();
    if (isBroken) {
      const mediaId = row?.media_id ?? '';
      expect((await decide(job, { action: 'accept', mediaId })).statusCode).toBe(409);
      expect((await me.send('GET', `/api/jobs/${job.id}/received/${mediaId}`)).statusCode).toBe(
        404,
      );
    }
    expect((await decide(job, { action: 'give_up' })).json()).toMatchObject({ status: 'failed' });
  }
});

test('没有写总时长的 MP3 只收到一半：重试时仍然和供应商说的时长核对，不会变成完成', async () => {
  const { job } = await speakOne();
  const directory = await studio.media.createTemporary();
  const path = join(directory, 'a.mp3');
  const sine = ['-f', 'lavfi', '-i', 'sine=d=6'];
  await runFfmpeg([...sine, '-write_xing', '0', '-id3v2_version', '0'], path);
  const whole = await readFile(path);
  start({
    speech: () => ({
      synthesize: async () => ({
        audio: whole.subarray(0, whole.length / 2),
        characters: 8,
        durationMs: 6000,
      }),
    }),
  });
  const failed = await wait(job, 'download_failed');
  expect(failed.problem).toContain('供应商说的是 6 秒');
  expect(Math.abs(receivedOf(failed).durationMs - 3000)).toBeLessThan(200);
});
