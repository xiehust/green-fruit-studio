import { Readable } from 'node:stream';
import { transitions } from '@green-fruit/jobs';
import { StorageFullError } from '@green-fruit/media';
import { RejectedError, type VideoStatus, type VideoVendor } from '@green-fruit/models';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import type { Job } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { mediaFiles, settingsClient } from '../../api/test/support.ts';
import { onlyVendors } from '../src/vendors.ts';
import { runWorker } from '../src/worker.ts';

/**
 * 联系供应商要等一会儿。等的时候，编号可能已经还给了别的任务，人也可能给它填了新的编号。
 * 这时才到的回答说的是旧编号，不能写到任务上。
 */
vi.setConfig({ testTimeout: 60_000 });
const OLD = 'number-of-b';
const NEW = 'number-of-a';
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let stop: () => Promise<void> = async () => {};
let unblock = () => {};
let logs: string[];

beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  logs = [];
  vi.spyOn(console, 'warn').mockImplementation((line) => void logs.push(String(line)));
});
afterEach(async () => {
  unblock();
  await stop();
  await studio.stop();
  vi.restoreAllMocks();
});

function start(video: Partial<VideoVendor>) {
  const { db, pool, media } = studio;
  const options = { db, media, stepMs: 50 };
  const controller = new AbortController();
  const running = runWorker(
    {
      db,
      media,
      openImage: async () => expect.fail('没有图片任务'),
      openMusic: async () => expect.fail('没有音乐任务'),
      openVideo: onlyVendors({ ...createSimulatedVideoVendor(options), ...video }),
      retryMs: 50,
      openSpeech: async () => createSimulatedSpeechVendor(options),
      openTextModel: async () => expect.fail('没有拆分任务'),
    },
    pool,
    controller.signal,
    20,
  );
  stop = async () => {
    controller.abort();
    await running;
  };
}

/** 停在第一次被调用的地方，直到放开。 */
function holdFirst() {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  let used = false;
  unblock = released.resolve;
  return {
    reached: reached.promise,
    release: released.resolve,
    wait: async () => {
      if (used) return;
      used = true;
      reached.resolve();
      await released.promise;
    },
  };
}

/** A 填了其实属于 B 的编号，正在供应商处理中。B 还不知道自己的编号。 */
async function twoJobs() {
  const { shot } = await me.newReadyShot();
  const [a, b] = [await me.submitVideo(shot), await me.submitVideo(shot)];
  for (const { id } of [a, b]) {
    await transitions.startSubmitting(studio.db, id);
    await transitions.markUnknown(studio.db, id, '超时');
  }
  const fill = (job: Job, providerJobId: string) =>
    transitions.resolveUnknown(
      studio.db,
      job,
      { action: 'provider_id', providerJobId },
      me.account.id,
      null,
    );
  await fill(a, OLD);
  return {
    a,
    b,
    shot,
    /** 编号还给 B，人马上给 A 填上对的。 */
    correct: async () => {
      await transitions.saveProviderJobId(studio.db, b.id, OLD);
      expect((await me.readJob(a.id)).status).toBe('unknown');
      await fill(a, NEW);
    },
  };
}
const running: VideoStatus = { status: 'running' };
const succeeded: VideoStatus = {
  status: 'succeeded',
  resultUrl: 'x',
  usage: { seconds: 5, images: 4 },
};
/** 给处理完旧回答留出时间。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const untouched = {
  status: 'submitted',
  providerJobId: NEW,
  costCents: 250,
  costState: 'reserved',
  problem: '',
  result: null,
};

test.each<[string, () => Promise<VideoStatus>]>([
  ['成功', async () => succeeded],
  ['成功但没有用量', async () => ({ status: 'succeeded', resultUrl: 'x' }) as VideoStatus],
  ['生成失败', async () => ({ status: 'failed', reason: '审核不通过' })],
  ['已取消', async () => ({ status: 'cancelled' })],
  ['查不到', async () => ({ status: 'not_found' })],
  [
    '查询出错',
    async () => {
      throw new Error('断线');
    },
  ],
])('等查询时编号换了，旧编号的回答是“%s”：不写到任务上', async (_name, answer) => {
  const { a, b, correct } = await twoJobs();
  const hold = holdFirst();
  start({
    query: async (id) => {
      if (id !== OLD || (await me.readJob(b.id)).providerJobId === OLD) return running;
      await hold.wait();
      return answer();
    },
    download: async () => {
      throw new Error('不该下载');
    },
  });
  await hold.reached;
  await correct();
  hold.release();
  await settle();
  expect(await me.readJob(a.id)).toMatchObject(untouched);
  expect(await me.readJob(b.id)).toMatchObject({ status: 'submitted', providerJobId: OLD });
  expect(logs.join()).toContain(a.id);
  expect(logs.join()).toContain('丢弃');
});

test.each<[string, () => Promise<void>]>([
  ['成功', async () => {}],
  [
    '被拒绝',
    async () => {
      throw new RejectedError('已经开始生成');
    },
  ],
  [
    '出错',
    async () => {
      throw new Error('断线');
    },
  ],
])('等供应商取消时编号换了，取消%s：不影响换了编号的任务', async (_name, answer) => {
  const { a, correct } = await twoJobs();
  const hold = holdFirst();
  await transitions.requestCancel(studio.db, a.id, me.account.id);
  start({
    query: async (id) => (id === OLD ? { status: 'queued' } : running),
    cancel: async () => {
      await hold.wait();
      await answer();
    },
  });
  await hold.reached;
  await correct();
  hold.release();
  await settle();
  const latest = await me.readJob(a.id);
  expect(latest).toMatchObject({ ...untouched, cancelRequested: false });
  expect(latest.events.map((event) => event.message).join()).not.toMatch(/没有取消|供应商已取消/);
});

test.each<[string, Buffer]>([
  ['完整', Buffer.alloc(0)],
  ['不完整', Buffer.from('不是视频')],
  ['存不下', Buffer.alloc(0)],
])('等下载时编号换了，旧编号的文件%s：不当成它的结果，也不留在它名下', async (kind, broken) => {
  const { a, b, correct } = await twoJobs();
  const hold = holdFirst();
  const { db, media } = studio;
  const real = createSimulatedVideoVendor({ db, media, stepMs: 1 });
  const { providerJobId } = await real.submit({
    jobId: a.id,
    prompt: 'x',
    durationSeconds: 5,
    aspectRatio: '9:16',
    files: [],
    scenario: 'success',
  });
  start({
    query: async (id) => (id === OLD ? succeeded : running),
    download: async (_url, signal) => {
      await hold.wait();
      // 空间不够时不再重试，直接标为下载失败。
      if (kind === '存不下') throw new StorageFullError('存储空间不够');
      return kind === '完整'
        ? real.download(`simulated://${providerJobId}/1`, signal)
        : { content: Readable.from([broken]), bytes: null };
    },
  });
  await hold.reached;
  await correct();
  // 另一个后台进程已经查到新编号成功，也到了下载这一步，所以光看状态分不出来。
  const seen = { id: a.id, status: 'submitted' as const, provider_job_id: NEW };
  expect(await transitions.startDownloading(db, seen, 250)).toBe(true);
  // 让这里的后台先不接着处理它，只看旧的下载会做什么。
  const later = new Date(Date.now() + 60_000);
  await db.updateTable('jobs').set({ next_attempt_at: later }).where('id', '=', a.id).execute();
  hold.release();
  await settle();
  await settle();
  expect(await me.readJob(a.id)).toMatchObject({
    status: 'downloading',
    providerJobId: NEW,
    costCents: 250,
    problem: '',
    result: null,
  });
  // B 自己也会下载，不完整的留在 B 名下是对的。
  const kept = db.selectFrom('received_results').selectAll().where('job_id', '=', a.id);
  expect(await kept.execute()).toEqual([]);
  if (kind === '完整') {
    // 用不上的文件也不留在磁盘上。B 的是它自己下载的。
    await expect
      .poll(async () => (await me.readJob(b.id)).status, { timeout: 15_000 })
      .toBe('succeeded');
    // 两边谁先做完不一定，所以等到对上为止。
    const extra = async () => {
      const records = await db.selectFrom('media_files').selectAll().execute();
      return (await mediaFiles(studio)).length - records.length;
    };
    await expect.poll(extra, { timeout: 15_000 }).toBe(0);
  }
});

test.each<[string, Error]>([
  ['明确拒绝', new RejectedError('参数错误')],
  ['超时', new Error('超时')],
])('等提交的回答时，人已经填了编号，回答是%s：不推翻人的决定', async (_name, error) => {
  const { shot } = await me.newReadyShot();
  const hold = holdFirst();
  start({
    submit: async () => {
      await hold.wait();
      throw error;
    },
    query: async () => running,
  });
  const job = await me.submitVideo(shot);
  await hold.reached;
  await transitions.markUnknown(studio.db, job.id, '另一个进程接手');
  await transitions.resolveUnknown(
    studio.db,
    job,
    { action: 'provider_id', providerJobId: NEW },
    me.account.id,
    null,
  );
  hold.release();
  await settle();
  expect(await me.readJob(job.id)).toMatchObject(untouched);
});

test('准备素材时别的进程已经提交了，这边才说素材准备不了：不释放预算', async () => {
  const { shot } = await me.newReadyShot();
  const { id } = await me.submitVideo(shot);
  const { db } = studio;
  const sent = { id, status: 'queued', provider_job_id: null } as const;
  await transitions.startSubmitting(db, id);
  expect(await transitions.fail(db, sent, '素材准备不了')).toBe(false);
  expect(await me.readJob(id)).toMatchObject({ status: 'submitting', costState: 'reserved' });
  expect(logs.join()).toContain('丢弃');
});
