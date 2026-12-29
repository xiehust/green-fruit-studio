import { mkdir, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { transitions } from '@green-fruit/jobs';
import { type MediaStore, runFfmpeg, StorageFullError } from '@green-fruit/media';
import type { SpeechVendor, VideoStatus, VideoVendor } from '@green-fruit/models';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import type { Job } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { waitForJob } from '../../../test/support/worker.ts';
import { cleanMedia } from '../../api/src/clean-media.ts';
import { expectRecordsHaveFiles, mediaFiles, settingsClient } from '../../api/test/support.ts';
import { onlyVendors } from '../src/vendors.ts';
import { runWorker } from '../src/worker.ts';

/**
 * 在同一个进程里运行后台循环，把供应商或磁盘换成会出问题的，测拿到结果之后的每一步。
 * 其余都是真实的：数据库、文件和 FFmpeg。
 */
vi.setConfig({ testTimeout: 60_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let stop: () => Promise<void> = async () => {};
/** 放开正在等的供应商。用例中途失败时也要放开，否则停止时会一直等它。 */
let unblock = () => {};

beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  unblock();
  await stop();
  await studio.stop();
});

interface Changes {
  video?: (real: VideoVendor) => Partial<VideoVendor>;
  speech?: (real: SpeechVendor) => Partial<SpeechVendor>;
  media?: (real: MediaStore) => Partial<MediaStore>;
  db?: Studio['db'];
}
function start(changes: Changes = {}) {
  const { db, pool, media } = studio;
  const options = { db, media, stepMs: 50 };
  const video = createSimulatedVideoVendor(options);
  const speech = createSimulatedSpeechVendor(options);
  const controller = new AbortController();
  const running = runWorker(
    {
      db: changes.db ?? db,
      media: { ...media, ...changes.media?.(media) },
      openVideo: onlyVendors({ ...video, ...changes.video?.(video) }),
      retryMs: 50,
      speech: { ...speech, ...changes.speech?.(speech) },
      openTextModel: async () => expect.fail('没有拆分任务'),
    },
    pool,
    controller.signal,
    20,
  );
  stop = async () => {
    controller.abort();
    await running;
    stop = async () => {};
  };
}
const wait = (job: Pick<Job, 'id'>, status: Job['status']) =>
  waitForJob(me.readJob, job.id, status);
const received = () => studio.db.selectFrom('received_results').selectAll().execute();
const requests = async () =>
  (await studio.db.selectFrom('simulated_requests').selectAll().execute()).length;
const speakOne = async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  return { shot, job };
};
/** 只给出前面一部分，不报错。 */
const cut = (content: Readable, part: number) =>
  Readable.from(
    (async function* () {
      const all = Buffer.concat(await content.toArray());
      yield all.subarray(0, Math.floor(all.length * part));
    })(),
  );

test.each([0.9, 0.5, 0.2])(
  '视频只下载到 %d，没有报错：不当成完成，之后重新下载到完整的',
  async (part) => {
    const { shot } = await me.newReadyShot();
    let downloads = 0;
    start({
      video: (real) => ({
        download: async (...args) => {
          const { content } = await real.download(...args);
          downloads += 1;
          return { content: downloads === 1 ? cut(content, part) : content, bytes: null };
        },
      }),
    });
    const done = await wait(await me.submitVideo(shot), 'succeeded');
    expect(downloads).toBe(2);
    expect(done.costCents).toBe(250);
    expect(Math.abs((done.result?.durationMs ?? 0) - 5000)).toBeLessThan(100);
    // 不完整的那份已经用不着，删掉了。
    expect(await received()).toEqual([]);
  },
);

test('大小或时长和供应商说的不同，也不当成完成', async () => {
  const { shot } = await me.newReadyShot();
  let round = 0;
  start({
    video: (real) => ({
      download: async (...args) => {
        const { content, bytes } = await real.download(...args);
        return { content, bytes: round === 0 ? (bytes ?? 0) + 1 : bytes };
      },
      query: async (...args) => {
        const status = await real.query(...args);
        if (round !== 1 || status.status !== 'succeeded') return status;
        return { ...status, usage: { ...status.usage, seconds: 6 } };
      },
    }),
  });
  const job = await me.submitVideo(shot);
  expect((await wait(job, 'download_failed')).problem).toContain('供应商说有');
  round = 1;
  await me.post(`/api/jobs/${job.id}/retry-download`);
  await expect
    .poll(async () => (await me.readJob(job.id)).problem, { timeout: 15_000 })
    .toMatch(/供应商说的是 6 秒$/);
  expect((await wait(job, 'download_failed')).result).toBeNull();
  round = 2;
  await me.post(`/api/jobs/${job.id}/retry-download`);
  await wait(job, 'succeeded');
});

test('没通过检查的文件先留着，清理时也不删；供应商那里没有了，还能用它再检查', async () => {
  const { shot } = await me.newReadyShot();
  let expired = false;
  start({
    video: (real) => ({
      // 内容其实完整，只是供应商说的大小不对。
      download: async (...args) => ({ ...(await real.download(...args)), bytes: 1 }),
      query: async (...args) =>
        expired ? ({ status: 'not_found' } as VideoStatus) : real.query(...args),
    }),
  });
  const job = await me.submitVideo(shot);
  await wait(job, 'download_failed');
  const [kept] = await received();
  expect(kept).toMatchObject({ job_id: job.id, content: null });
  // 试了三次，只留一份。
  expect(await mediaFiles(studio)).toContain(kept?.media_id);
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await cleanMedia(studio.db, studio.media, { remove: true, now: later });
  expect(await mediaFiles(studio)).toContain(kept?.media_id);

  expired = true;
  await me.post(`/api/jobs/${job.id}/retry-download`);
  const done = await wait(job, 'succeeded');
  expect(done.costCents).toBe(250);
  expect(await received()).toEqual([]);
});

test('配音写文件失败：费用照记，内容留在数据库里，恢复后自动保存，不重新合成', async () => {
  const { job } = await speakOne();
  let broken = true;
  start({
    media: (real) => ({
      write: async (...args) => {
        if (broken) throw new Error('EACCES: 没有写入权限');
        return real.write(...args);
      },
    }),
  });
  await expect
    .poll(async () => (await me.readJob(job.id)).problem, { timeout: 10_000 })
    .toContain('没有写入权限');
  expect(await me.readJob(job.id)).toMatchObject({
    status: 'downloading',
    costCents: 1,
    costState: 'settled',
  });
  expect((await received())[0]?.content?.length).toBeGreaterThan(1000);
  broken = false;
  const done = await wait(job, 'succeeded');
  expect(done.result?.contentType).toBe('audio/wav');
  expect([await requests(), await received()]).toEqual([1, []]);
});

test('磁盘写满时等人处理，不能再花钱重做；腾出空间后手动再试，用的是原来的内容', async () => {
  const { shot, job } = await speakOne();
  let full = true;
  let attempts = 0;
  start({
    media: (real) => ({
      write: async (...args) => {
        attempts += 1;
        if (full) throw new StorageFullError('存储空间不够');
        return real.write(...args);
      },
    }),
  });
  await wait(job, 'download_failed');
  // 空间不会自己变出来，不用反复试。
  expect(attempts).toBe(1);
  expect((await me.shotJobs(shot.id)).lines[0]).toMatchObject({ pending: true, take: null });
  const again = await me.trySpeak(shot.id);
  expect([again.statusCode, again.json().error]).toEqual([409, 'not_ready']);
  full = false;
  await me.post(`/api/jobs/${job.id}/retry-download`);
  await wait(job, 'succeeded');
  expect(await requests()).toBe(1);
});

test('读到任务时它刚好处理完：不会拿着旧的记录再下载一遍', async () => {
  const { shot } = await me.newReadyShot();
  const job = await me.submitVideo(shot);
  let downloads = 0;
  let held = false;
  const seen = Promise.withResolvers<void>();
  unblock = seen.resolve;
  // 后台读到“下载中”之后停住，等手上这次处理完，再把读到的旧记录交给它。
  const db = studio.db.withPlugin({
    transformQuery: ({ node }) => node,
    transformResult: async ({ result }) => {
      const isDue = result.rows.some((row) => row.status === 'downloading' && 'input' in row);
      if (isDue && !held) {
        held = true;
        seen.resolve();
        await wait(job, 'succeeded');
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return result;
    },
  });
  start({
    db,
    video: (real) => ({
      download: async (...args) => {
        downloads += 1;
        const result = await real.download(...args);
        await seen.promise;
        return result;
      },
    }),
  });
  await seen.promise;
  await wait(job, 'succeeded');
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect([held, downloads]).toEqual([true, 1]);
  await expectRecordsHaveFiles(studio);
  const records = await studio.db.selectFrom('media_files').selectAll().execute();
  expect(await mediaFiles(studio)).toHaveLength(records.length);
});

test('配音内容不完整：不当成完成，原样留着，写明原因', async () => {
  const { job } = await speakOne();
  start({
    speech: (real) => ({
      synthesize: async (request) => {
        const result = await real.synthesize(request);
        return { ...result, audio: result.audio.subarray(0, result.audio.length / 3) };
      },
    }),
  });
  const failed = await wait(job, 'download_failed');
  expect(failed.problem).toContain('不完整');
  expect([failed.costCents, failed.costState]).toEqual([1, 'settled']);
  expect(await received()).toHaveLength(1);
  // 试了三次，除了留给人听的那一份，没有多余的文件。
  const records = await studio.db.selectFrom('media_files').selectAll().execute();
  expect(await mediaFiles(studio)).toHaveLength(records.length + 1);
});

test('入库失败时结果也留着，之后能重试', async () => {
  const { shot } = await me.newReadyShot();
  const { shot: other } = await me.newReadyShot({ texts: ['好。'] });
  // 让数据库明确拒绝这条记录。
  await studio.pool.query(
    `alter table media_files add constraint broken check (duration_ms is null) not valid`,
  );
  start();
  const video = await wait(await me.submitVideo(shot), 'download_failed');
  const [speech] = (await me.speak(other.id)).jobs as [Job];
  await wait(speech, 'download_failed');
  expect(await received()).toHaveLength(2);
  await studio.pool.query('alter table media_files drop constraint broken');
  for (const job of [video, speech]) {
    await me.post(`/api/jobs/${job.id}/retry-download`);
    await wait(job, 'succeeded');
  }
  expect([await requests(), await received()]).toEqual([2, []]);
});

test('按实际用量结算，不是按预计：少了、多了都照供应商给的算', async () => {
  const { shot } = await me.newReadyShot();
  const { shot: speaking } = await me.newReadyShot({ texts: ['好。'] });
  const usages = [
    // 4 秒，图片没有超过 5 张。
    { usage: { seconds: 4, images: 4 }, cents: 200 },
    // 5 秒，7 张图，超出 2 张。
    { usage: { seconds: 5, images: 7 }, cents: 290 },
  ];
  let current = usages[0];
  start({
    video: (real) => ({
      query: async (...args) => {
        const status = await real.query(...args);
        return status.status === 'succeeded' && current
          ? { ...status, usage: current.usage }
          : status;
      },
      // 时长由上一条测试核对，这里只看钱。
      download: async () => {
        throw new Error('先不下载');
      },
    }),
    speech: (real) => ({
      synthesize: async (request) => ({ ...(await real.synthesize(request)), characters: 100 }),
    }),
  });
  for (const one of usages) {
    current = one;
    const before = (await me.shotJobs(shot.id)).spending.simulated.settledCents;
    const job = await me.submitVideo(shot);
    expect(job.estimatedCents).toBe(250);
    const settled = await wait(job, 'download_failed');
    expect([settled.costCents, settled.costState]).toEqual([one.cents, 'settled']);
    expect((await me.shotJobs(shot.id)).spending.simulated).toEqual({
      reservedCents: 0,
      settledCents: before + one.cents,
    });
  }
  // 100 个字符是 3.5 分，按 4 分算；预计是 1 分。
  const [speech] = (await me.speak(speaking.id)).jobs as [Job];
  expect(speech.estimatedCents).toBe(1);
  expect((await wait(speech, 'succeeded')).costCents).toBe(4);
});

test.each([
  [undefined, '供应商没有给时长'],
  [{}, '供应商没有给时长'],
  [{ seconds: 0, images: 4 }, '供应商没有给时长'],
  [{ seconds: 5 }, '供应商没有给全用量'],
])(
  '供应商说成功但用量是 %j：视频已经在了，按请求的时长结算并写明，把实际时长也记下来',
  async (usage, why) => {
    const { shot } = await me.newReadyShot();
    start({
      video: (real) => ({
        query: async (...args) => {
          const status = await real.query(...args);
          return status.status === 'succeeded' ? ({ ...status, usage } as VideoStatus) : status;
        },
      }),
    });
    const done = await wait(await me.submitVideo(shot), 'succeeded');
    expect(done.costCents).toBe(250);
    const steps = done.events.map(({ message }) => message).join();
    expect(steps).toContain(`${why}，按请求的 5 秒结算 2.50 元`);
    expect(steps).toMatch(/文件实际 5(\.\d+)? 秒，之前按请求的 5 秒结算/);
  },
);

test('用量和下载地址都没有给：不结算，放慢再查；给了之后正常完成', async () => {
  const { shot } = await me.newReadyShot();
  let missing = true;
  let queries = 0;
  start({
    video: (real) => ({
      query: async (...args) => {
        const status = await real.query(...args);
        if (status.status !== 'succeeded') return status;
        queries += 1;
        return missing
          ? ({ ...status, usage: undefined, resultUrl: null } as unknown as VideoStatus)
          : status;
      },
    }),
  });
  const job = await me.submitVideo(shot);
  await expect
    .poll(async () => (await me.readJob(job.id)).problem, { timeout: 10_000 })
    .toContain('没有给用量');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(queries).toBeLessThan(10);
  expect(await me.readJob(job.id)).toMatchObject({ status: 'submitted', costState: 'reserved' });
  missing = false;
  expect((await wait(job, 'succeeded')).costCents).toBe(250);
});

test('为别的模型提交的任务不发给现在的供应商：没提交的结束并释放，已提交的等着', async () => {
  const { shot } = await me.newReadyShot();
  const { shot: speaking } = await me.newReadyShot({ texts: ['好。'] });
  const queued = await me.submitVideo(shot);
  const waiting = await me.submitVideo(shot);
  const [speech] = (await me.speak(speaking.id)).jobs as [Job];
  await transitions.startSubmitting(studio.db, waiting.id);
  await transitions.saveProviderJobId(studio.db, waiting.id, 'earlier');
  let contacted = 0;
  const other = () => ({
    simulated: false,
    submit: async () => {
      contacted += 1;
      return { providerJobId: 'x' };
    },
    query: async () => {
      contacted += 1;
      return { status: 'queued' } as VideoStatus;
    },
  });
  start({
    video: other,
    speech: () => ({
      model: 'other-model',
      synthesize: async () => {
        contacted += 1;
        return { audio: Buffer.alloc(0), characters: 1 };
      },
    }),
  });
  for (const job of [queued, speech]) {
    const failed = await wait(job, 'failed');
    expect(failed.problem).toMatch(/^这个任务要用 模拟 .*，现在接的是 .*，没有提交$/);
    expect([failed.costCents, failed.costState]).toEqual([0, 'released']);
  }
  await expect.poll(async () => (await me.readJob(waiting.id)).problem).toContain('暂时不能继续');
  expect(contacted).toBe(0);
});

/** 第一个提交后超时，变成状态不明；第二个和它同时提交，一直在等供应商给编号。 */
async function takeWrongNumber(changes: Partial<VideoVendor> = {}) {
  const { shot } = await me.newReadyShot();
  const waiting = Promise.withResolvers<void>();
  const secondReceived = Promise.withResolvers<void>();
  unblock = () => {
    waiting.resolve();
    secondReceived.resolve();
  };
  // 固定先后：供应商先收到第一个，第二个才开始提交；第二个也收到了，第一个才超时。
  start({
    video: (real) => ({
      submit: async (submission) => {
        if (submission.scenario === 'submit_timeout') {
          try {
            return await real.submit(submission);
          } finally {
            await secondReceived.promise;
          }
        }
        const result = await real.submit(submission);
        secondReceived.resolve();
        await waiting.promise;
        return result;
      },
      ...changes,
    }),
  });
  const timedOut = await me.submitVideo(shot, 'submit_timeout');
  await expect.poll(requests, { timeout: 10_000 }).toBe(1);
  const { id: secondId } = await me.submitVideo(shot);
  const first = await wait(timedOut, 'unknown');
  const second = await me.readJob(secondId);
  expect(second.status).toBe('submitting');
  const { id: providerJobId } = await studio.db
    .selectFrom('simulated_requests')
    .select('id')
    .where((eb) => eb(eb.ref('payload', '->>').key('jobId' as never), '=', secondId as never))
    .executeTakeFirstOrThrow();
  return { shot, first, second, providerJobId, answer: waiting.resolve };
}

test('编号填给了别的任务：供应商把它给了谁就是谁的，填错的回到状态不明', async () => {
  const { first, second, providerJobId, answer } = await takeWrongNumber();
  // 还在等编号的那个不列为线索，只列真正属于第一个的；也不能这时候填。
  const clues = (await me.send('GET', `/api/jobs/${first.id}/clues`)).json();
  const listed = clues.map((clue: { providerJobId: string }) => clue.providerJobId);
  expect(listed).toHaveLength(1);
  expect(listed).not.toContain(providerJobId);
  const refused = await me.send('POST', `/api/jobs/${first.id}/resolve`, {
    body: { action: 'provider_id', providerJobId },
  });
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
  expect(refused.json().message).toContain('正在等供应商给编号');

  // 就算绕过了界面，也不会让第一个拿走第二个的结果。
  const taken = { action: 'provider_id', providerJobId } as const;
  await transitions.resolveUnknown(studio.db, first, taken, me.account.id, null);
  answer();
  const done = await wait(second, 'succeeded');
  expect(done.providerJobId).toBe(providerJobId);
  const returned = await wait(first, 'unknown');
  expect(returned).toMatchObject({
    providerJobId: null,
    costCents: 250,
    costState: 'reserved',
    result: null,
  });
  expect(returned.problem).toContain('其实是另一个任务的');
});

test('归还编号时，那一个已经结算过的，恢复成占用预计费用', async () => {
  const { shot, first, second, providerJobId, answer } = await takeWrongNumber({
    download: async () => {
      throw new Error('先不下载');
    },
    query: async () => ({
      status: 'succeeded',
      resultUrl: 'simulated://x/1',
      usage: { seconds: 4, images: 4 },
    }),
  });
  const taken = { action: 'provider_id', providerJobId } as const;
  await transitions.resolveUnknown(studio.db, first, taken, me.account.id, null);
  expect((await wait(first, 'download_failed')).costCents).toBe(200);
  answer();
  await wait(second, 'download_failed');
  expect(await me.readJob(first.id)).toMatchObject({
    status: 'unknown',
    costCents: 250,
    costState: 'reserved',
  });
  // 实际只生成了一次，只结算一次。
  expect((await me.shotJobs(shot.id)).spending.simulated).toEqual({
    reservedCents: 250,
    settledCents: 200,
  });
});

test('等供应商回答的时间再长，只要还在等，就不会标为状态不明', async () => {
  const { second, answer } = await takeWrongNumber();
  await new Promise((resolve) => setTimeout(resolve, 6000));
  expect((await me.readJob(second.id)).status).toBe('submitting');
  answer();
  const done = await wait(second, 'succeeded');
  expect(done.events.some((event) => event.status === 'unknown')).toBe(false);
});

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

test('结果其实已经入库、只是确认没有传回来：文件不能删', async () => {
  const { shot } = await me.newReadyShot();
  const job = await me.submitVideo(shot);
  let lost = 0;
  // 事务已经提交，之后连接断开，后台只知道出错了。
  const db = new Proxy(studio.db, {
    get(target, key) {
      if (key !== 'transaction') {
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return () => ({
        execute: async (run: Parameters<ReturnType<typeof target.transaction>['execute']>[0]) => {
          const result = await target.transaction().execute(run);
          if (lost === 0 && (await me.readJob(job.id)).status === 'succeeded') {
            lost += 1;
            throw new Error('Connection terminated unexpectedly');
          }
          return result;
        },
      });
    },
  });
  start({ db });
  const done = await wait(job, 'succeeded');
  // 等它重试过一次，确认没有把文件当成用不上的。
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(lost).toBe(1);
  await expectRecordsHaveFiles(studio);
  const played = await me.send('GET', `/api/media/${done.result?.mediaId}`);
  expect(played.statusCode).toBe(200);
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

test('撞号时那一个已经失败：说明里写的是它真正的状态', async () => {
  const { shot } = await me.newReadyShot();
  start({
    video: () => ({
      submit: async () => ({ providerJobId: 'same' }),
      query: async () => ({ status: 'failed', reason: '生成失败' }),
    }),
  });
  await wait(await me.submitVideo(shot), 'failed');
  const second = await wait(await me.submitVideo(shot), 'unknown');
  expect(second.problem).toContain('已经记在另一个任务上（失败）');
});

test('撞号时那一个已经完成：两边都记下编号，后一个标为状态不明，不会卡住', async () => {
  const { shot } = await me.newReadyShot();
  start({ video: () => ({ submit: async () => ({ providerJobId: done.providerJobId ?? '' }) }) });
  await stop();
  start();
  const done = await wait(await me.submitVideo(shot), 'succeeded');
  await stop();
  start({ video: () => ({ submit: async () => ({ providerJobId: done.providerJobId ?? '' }) }) });
  const second = await wait(await me.submitVideo(shot), 'unknown');
  expect(second.problem).toContain(done.providerJobId);
  expect((await me.readJob(done.id)).events.at(-1)?.message).toContain('请核对结果');
});

test('停在“提交中”却没有人在处理的，过几秒标为状态不明，不用重启', async () => {
  start();
  const { shot } = await me.newReadyShot();
  await stop();
  const job = await me.submitVideo(shot);
  start();
  await wait(job, 'succeeded');
  // 就像确认没有传回来：数据库记下了“提交中”，但没有人在处理。
  const stuck = await me.submitVideo(shot);
  await studio.db
    .updateTable('jobs')
    .set({ status: 'submitting', next_attempt_at: new Date(Date.now() + 60_000) })
    .where('id', '=', stuck.id)
    .where('status', '=', 'queued')
    .execute();
  const latest = await me.readJob(stuck.id);
  if (latest.status === 'submitting') await wait(stuck, 'unknown');
});

test('启动时清掉很久以前留下的临时目录，刚建的不动', async () => {
  const temporary = join(studio.mediaDirectory, '.tmp');
  const old = join(temporary, 'work-old');
  await mkdir(old, { recursive: true });
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await utimes(old, yesterday, yesterday);
  const recent = await studio.media.createTemporary();
  start();
  const { readdir } = await import('node:fs/promises');
  await expect.poll(async () => await readdir(temporary)).toEqual([recent.split('/').at(-1)]);
});

test('能看出有没有后台进程在工作；花费和任务总是同一时刻的', async () => {
  const { shot, work } = await me.newReadyShot();
  expect((await me.shotJobs(shot.id)).workerRunning).toBe(false);
  start();
  await expect.poll(async () => (await me.shotJobs(shot.id)).workerRunning).toBe(true);
  const jobs = await Promise.all(Array.from({ length: 6 }, () => me.submitVideo(shot)));
  let checked = 0;
  while ((await me.readJob(jobs.at(-1)?.id ?? '')).status !== 'succeeded') {
    const { budget, jobs: listed } = (await me.send('GET', `/api/works/${work.id}/jobs`)).json();
    const { reservedCents, settledCents } = budget.spending.simulated;
    const sum = (state: string) =>
      listed
        .filter((job: Job) => job.costState === state)
        .reduce((total: number, job: Job) => total + job.costCents, 0);
    expect([reservedCents, settledCents]).toEqual([sum('reserved'), sum('settled')]);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(3);
  await stop();
  await expect.poll(async () => (await me.shotJobs(shot.id)).workerRunning).toBe(false);
});
