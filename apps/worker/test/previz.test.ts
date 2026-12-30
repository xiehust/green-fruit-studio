import { writeFile } from 'node:fs/promises';
import { inspectAudioVideo } from '@green-fruit/media';
import { PREVIZ_VERSIONS_KEPT, type SegmentPreviz } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { pickOldDrafts, tidyPrevizes } from '../src/previzes.ts';

vi.setConfig({ testTimeout: 180_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

test('存下的白模，后台画成 24 帧的视频，和网页上看到的一样；没有在用的不画，太久以前的版本清掉', async () => {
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
  // 刚做的几版可能正等着主人批准，两天之后才清。
  await studio.pool.query(`update previzes set created_at = now() - interval '3 days'`);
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
  // 换掉的那些没有白白画一遍，写明要换回来才画。
  const { versions } = await read();
  const other = await me.send('GET', `/api/previzes/${versions[1]?.id}/video`);
  expect([other.statusCode, other.json().message]).toEqual([
    409,
    expect.stringContaining('换回它'),
  ]);
  await worker.stop();
  const drawn = await studio.db
    .selectFrom('previzes')
    .select('number')
    .where('video_id', 'is not', null)
    .execute();
  expect(drawn).toEqual([{ number: 15 }]);
  await expectRecordsHaveFiles(studio);
});

const CODE = "person('甲').walk([0, 1], [1, 0])\ncamera(1, { look: [0, 1, 0] })";
const read = async (segmentId: string) =>
  (await me.send('GET', `/api/segments/${segmentId}/previz`)).json<SegmentPreviz>();
const save = async (segmentId: string) => {
  const { current } = await read(segmentId);
  const response = await me.send('POST', `/api/segments/${segmentId}/previz`, {
    body: { requestId: crypto.randomUUID(), code: CODE, replaces: current?.id ?? null },
  });
  expect(response.statusCode).toBe(200);
};
const choose = async (segmentId: string, previzId: string | null) => {
  const replaces = (await read(segmentId)).current?.id ?? null;
  const body = { previzId, replaces };
  return me.send('POST', `/api/segments/${segmentId}/previz/choice`, { body });
};
/** 三天之后再清：刚存下的可能正等着主人批准，不清。 */
const age = () => studio.pool.query(`update previzes set created_at = now() - interval '3 days'`);
const tidy = async () => {
  await age();
  await tidyPrevizes(studio);
};
const numbersOf = async (segmentId: string) =>
  (await read(segmentId)).versions.map(({ number }) => number);

test('画到一半被换掉的马上停，不耽误别的', async () => {
  const [long, short] = [(await me.newStory()).shot, (await me.newStory()).shot];
  await me.saveShot(long, { durationMs: 15_000 });
  await save(long.segment.id);
  const worker = await startWorker(studio);
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const { current } = await read(long.segment.id);
  await choose(long.segment.id, null);
  await me.saveShot(short, { durationMs: 1000 });
  await save(short.segment.id);
  await expect
    .poll(async () => (await read(short.segment.id)).current?.videoId, { timeout: 60_000 })
    .toEqual(expect.any(String));
  const row = await studio.db
    .selectFrom('previzes')
    .select(['video_id', 'attempts', 'problem'])
    .where('id', '=', current?.id ?? '')
    .executeTakeFirst();
  expect(row).toEqual({ video_id: null, attempts: 0, problem: '' });
  await worker.stop();
});

test('主人看过的、自己换过的，和他每句话最后的一版都留着，中间的草稿才清', async () => {
  const { shot } = await me.newStory();
  const { id: segmentId } = shot.segment;
  const agent = await connectAgent(studio);
  const drafts = async (count: number, owner_words: string) => {
    for (let index = 0; index < count; index += 1) {
      const code = `${CODE}\n// ${crypto.randomUUID()}`;
      await agent.use('save_previz', { shotId: shot.id, code, ...(index ? {} : { owner_words }) });
    }
  };
  await drafts(3, '写一段打斗');
  const target = { page: 'previz', shotId: shot.id };
  await agent.use('show_owner', { target, message: '看看白模' });
  await drafts(4, '跳高一点');
  await drafts(3, '再慢半拍');
  // 主人自己换回第 5 版看了看，又换回来。
  const { versions } = await read(segmentId);
  const fifth = versions.find(({ number }) => number === 5)?.id ?? '';
  await choose(segmentId, fifth);
  await choose(segmentId, versions[0]?.id ?? '');
  await drafts(12, '镜头低一点');
  await tidy();
  const recent = Array.from({ length: 12 }, (_, index) => 22 - index);
  // 3 是带主人看过的，5 是他换过的，7 和 10 是他前两句话最后的样子。
  expect(await numbersOf(segmentId)).toEqual([...recent, 10, 7, 5, 3]);
  await expectRecordsHaveFiles(studio);
});

test('不是 agent 写的各算一版；同一句话写了很多版的，只留最后一版和最近的', () => {
  const version = (id: string, quote: string | null, session: string | null = 'a') => ({
    id,
    quote,
    session,
    in_use: false,
    seen: false,
  });
  const many = (count: number, name: string, quote: string | null, session?: string | null) =>
    Array.from({ length: count }, (_, index) => version(`${name}${index}`, quote, session));
  expect(pickOldDrafts(many(14, '自己', null, null))).toEqual(['自己12', '自己13']);
  expect(
    pickOldDrafts([
      ...many(12, '新', '高一点'),
      ...many(2, '旧', '慢一点'),
      ...many(1, '早', ''),
      ...many(1, '更早', ''),
    ]),
  ).toEqual(['旧1', '更早0']);
});

test('清的时候正好被主人换上的那一版，不会清掉', async () => {
  const { shot } = await me.newStory();
  const { id: segmentId } = shot.segment;
  for (let index = 0; index < PREVIZ_VERSIONS_KEPT + 2; index += 1) await save(segmentId);
  const first = (await read(segmentId)).versions.at(-1)?.id ?? '';
  await age();
  await slowly(studio.pool, 'update on previzes', () =>
    overlap(
      () => choose(segmentId, first),
      () => tidyPrevizes(studio),
    ),
  );
  expect((await read(segmentId)).current?.number).toBe(1);
});

test('刚存下的不清，免得正等着主人批准的那一份用不上', async () => {
  const { shot } = await me.newStory();
  for (let index = 0; index < PREVIZ_VERSIONS_KEPT + 2; index += 1) await save(shot.segment.id);
  await tidyPrevizes(studio);
  expect(await numbersOf(shot.segment.id)).toHaveLength(PREVIZ_VERSIONS_KEPT + 2);
});

test('镜头删掉之后，它的白模和文件也清掉', async () => {
  const { shot } = await me.newStory();
  await save(shot.segment.id);
  const { current } = await read(shot.segment.id);
  const { version } = await me.readShot(shot.id);
  await me.send('DELETE', `/api/shots/${shot.id}`, { body: { version } });
  await tidy();
  const left = await studio.db
    .selectFrom('previzes')
    .select('id')
    .where('id', '=', current?.id ?? '')
    .execute();
  expect(left).toEqual([]);
  expect(await studio.media.read(current?.trackId ?? '')).toBeNull();
});
