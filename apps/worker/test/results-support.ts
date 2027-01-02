import { Readable } from 'node:stream';
import type { MediaStore } from '@green-fruit/media';
import type { SpeechVendor, VideoVendor } from '@green-fruit/models';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import type { Job } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { waitForJob } from '../../../test/support/worker.ts';
import { settingsClient } from '../../api/test/support.ts';
import { onlyVendors } from '../src/vendors.ts';
import { runWorker } from '../src/worker.ts';

/**
 * 在同一个进程里运行后台循环，把供应商或磁盘换成会出问题的，测拿到结果之后的每一步。
 * 其余都是真实的：数据库、文件和 FFmpeg。
 */
export let studio: Studio;
export let me: ReturnType<typeof settingsClient>;
export let stop: () => Promise<void> = async () => {};

/** 每个用例有自己的数据库和文件。 */
export function studioForEachTest() {
  vi.setConfig({ testTimeout: 60_000 });
  beforeEach(async () => {
    studio = await startStudio();
    me = settingsClient(await studio.signedIn('owner', 'admin'));
  });
  afterEach(async () => {
    await stop();
    await studio.stop();
  });
}

interface Changes {
  video?: (real: VideoVendor) => Partial<VideoVendor>;
  speech?: (real: SpeechVendor) => Partial<SpeechVendor>;
  media?: (real: MediaStore) => Partial<MediaStore>;
  db?: Studio['db'];
}
export function start(changes: Changes = {}) {
  const { db, pool, media } = studio;
  const options = { db, media, stepMs: 50 };
  const video = createSimulatedVideoVendor(options);
  const speech = createSimulatedSpeechVendor(options);
  const controller = new AbortController();
  const running = runWorker(
    {
      db: changes.db ?? db,
      media: { ...media, ...changes.media?.(media) },
      openImage: async () => expect.fail('没有图片任务'),
      openMusic: async () => expect.fail('没有音乐任务'),
      openVideo: onlyVendors({ ...video, ...changes.video?.(video) }),
      retryMs: 50,
      openSpeech: async () => ({ ...speech, ...changes.speech?.(speech) }),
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
export const wait = (job: Pick<Job, 'id'>, status: Job['status']) =>
  waitForJob(me.readJob, job.id, status);
export const received = () => studio.db.selectFrom('received_results').selectAll().execute();
export const requests = async () =>
  (await studio.db.selectFrom('simulated_requests').selectAll().execute()).length;
export const speakOne = async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  return { shot, job };
};
/** 只给出前面一部分，不报错。 */
export const cut = (content: Readable, part: number) =>
  Readable.from(
    (async function* () {
      const all = Buffer.concat(await content.toArray());
      yield all.subarray(0, Math.floor(all.length * part));
    })(),
  );
