import { writeFile } from 'node:fs/promises';
import { inspectAudioVideo } from '@green-fruit/media';
import { PREVIZ_VERSIONS_KEPT, type SegmentPreviz } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';

vi.setConfig({ testTimeout: 180_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

test('存下的白模，后台画成 24 帧的视频，和网页上看到的一样；太久以前的版本清掉', async () => {
  const { shot } = await me.newStory();
  await me.saveShot(shot, { durationMs: 1000 });
  const url = `/api/segments/${shot.segment.id}/previz`;
  let current: SegmentPreviz['current'] = null;
  for (let index = 0; index < PREVIZ_VERSIONS_KEPT + 3; index += 1) {
    const response = await me.send('POST', url, {
      body: {
        requestId: crypto.randomUUID(),
        code: `person('甲', { color: 'orange' }).walk([0, 1], [1, 0])\ncamera(1, { look: [0, 1, 0], distance: ${3 + index / 10} })`,
        replaces: current?.id ?? null,
      },
    });
    current = response.json<SegmentPreviz>().current;
  }
  const worker = await startWorker(studio);
  const read = async () => (await me.send('GET', url)).json<SegmentPreviz>();
  // 正在用的先画。
  await expect
    .poll(async () => (await read()).current?.videoId, { timeout: 90_000 })
    .toEqual(expect.any(String));
  const video = await me.send('GET', `/api/previzes/${current?.id}/video`);
  expect(video.headers['content-disposition']).toContain(
    encodeURIComponent('白模 镜头 1 第 15 版'),
  );
  const path = `${studio.mediaDirectory}/download.mp4`;
  await writeFile(path, video.rawPayload);
  expect(await inspectAudioVideo(path)).toEqual({
    contentType: 'video/mp4',
    durationMs: 1000,
    width: 768,
    height: 1344,
  });
  // 中间那一帧里看得到橙色的小人。
  const { videoId } = (await read()).current ?? {};
  const frame = await me.send('GET', `/api/media/${videoId}/thumbnail?width=320&at=500`);
  const { data } = await sharp(frame.rawPayload).raw().toBuffer({ resolveWithObject: true });
  let orange = 0;
  for (let at = 0; at < data.length; at += 3) {
    if ((data[at] ?? 0) > (data[at + 2] ?? 0) + 60) orange += 1;
  }
  expect(orange).toBeGreaterThan(200);

  const count = async () => (await studio.db.selectFrom('previzes').select('id').execute()).length;
  await expect.poll(count, { timeout: 60_000 }).toBe(PREVIZ_VERSIONS_KEPT);
  await worker.stop();
  await expectRecordsHaveFiles(studio);
});
