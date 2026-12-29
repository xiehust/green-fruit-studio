import type { EpisodeTimeline, Shot } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { countQueries } from '../../../test/support/count-queries.ts';
import { createManyWorks } from '../../../test/support/many-works.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

const read = async (episodeId: string): Promise<EpisodeTimeline> => {
  const response = await me.send('GET', `/api/episodes/${episodeId}/timeline`);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
};
const select = (segmentId: string, jobId: string | null, replaces: string | null = null) =>
  me.send('POST', `/api/segments/${segmentId}/selection`, { body: { jobId, replaces } });
async function generate(shot: Shot) {
  const job = await me.submitVideo(shot);
  await completeJobs(studio);
  return me.readJob(job.id);
}
test('要先登录；没有这一集时说明没有', async () => {
  const id = crypto.randomUUID();
  const anonymous = await studio.browser().send('GET', `/api/episodes/${id}/timeline`);
  expect(anonymous.statusCode).toBe(401);
  expect((await me.send('GET', `/api/episodes/${id}/timeline`)).statusCode).toBe(404);
});

test('画面依次用：选用的，最新的，地点的定稿，都没有就是纯色', async () => {
  const story = await me.newStory();
  const empty = await read(story.episode.id);
  expect(empty).toMatchObject({
    episodeId: story.episode.id,
    label: '第 1 集 · 重逢',
    aspectRatio: '9:16',
    durationMs: 5000,
  });
  expect(empty.shots).toMatchObject([
    { shotId: story.shot.id, number: 1, picture: { kind: 'blank' }, state: 'none', lines: [] },
  ]);

  const { episode, shot, location } = await me.newReadyShot();
  const [still] = (await read(episode.id)).shots;
  expect(still?.picture).toEqual({
    kind: 'still',
    imageId: location.images[0]?.id,
    location: '旧站台',
  });

  const first = await generate(shot);
  const second = await generate(shot);
  const latest = await read(episode.id);
  expect(latest.shots[0]).toMatchObject({
    state: 'todo',
    picture: {
      kind: 'video',
      jobId: second.id,
      mediaId: second.result?.mediaId,
      selected: false,
      simulated: true,
      expired: false,
      fromMs: 0,
      toMs: 5000,
    },
  });
  await select(shot.segment.id, first.id);
  expect((await read(episode.id)).shots[0]).toMatchObject({
    state: 'selected',
    picture: { jobId: first.id, selected: true },
  });
});

test('没有选用时跳过过期的，用最新的没过期的；都过期了还是用最新的，写明可能过期', async () => {
  const { episode, shot } = await me.newReadyShot();
  const old = await generate(shot);
  const changed = await me.saveShot(shot, { action: '低头' });
  const newer = await generate(changed);
  // 改回原样：第一个又有效了，第二个过期。
  const back = await me.saveShot(changed, { action: '抬头' });
  const picture = async () => (await read(episode.id)).shots[0]?.picture;
  expect(await picture()).toMatchObject({ jobId: old.id, expired: false });
  await me.saveShot(back, { action: '转身' });
  expect(await picture()).toMatchObject({ jobId: newer.id, expired: true });
  expect((await read(episode.id)).shots[0]?.state).toBe('todo');
});

test('台词用现在的配音；没有配音时静音，按字数估计', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['你来了。', '末班车，还有七分钟。'] });
  const [silent] = (await read(episode.id)).shots;
  expect(silent?.lines).toMatchObject([
    { text: '你来了。', character: '阿栀', speech: null, startMs: 300, endMs: 1200 },
    { speech: null, startMs: 1500 },
  ]);
  await me.speak(shot.id);
  await completeJobs(studio);
  const before = (await me.shotJobs(shot.id)).lines[0]?.takes[0];
  const [spoken] = (await read(episode.id)).shots;
  expect(spoken?.lines[0]).toMatchObject({
    speech: {
      jobId: before?.jobId,
      mediaId: before?.result.mediaId,
      simulated: true,
      expired: false,
    },
  });

  const line = spoken?.lines[0];
  expect((line?.endMs ?? 0) - (line?.startMs ?? 0)).toBe(before?.result.durationMs);

  // 台词改长，配音过期：字幕用现在的字，声音还是原来的，并且写明。
  await me.saveShot(await me.readShot(shot.id), {
    lines: shot.lines.map((line) => ({ ...line, text: '你到底还是来了。' })),
  });
  expect((await read(episode.id)).shots[0]?.lines[0]).toMatchObject({
    text: '你到底还是来了。',
    speech: { jobId: before?.jobId, expired: true },
  });
});

test('台词念不完时镜头延长，画面用完视频为止', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['一二三四五六七八九十'.repeat(3)] });
  const { shots, durationMs } = await read(episode.id);
  // 30 个字按每秒 4.5 个算约 6.7 秒，加上前后的空隙。
  expect(shots[0]).toMatchObject({ endMs: 7200, extendedMs: 2200, lines: [{ endMs: 7000 }] });
  expect(durationMs).toBe(7200);
  expect(shot.durationMs).toBe(5000);
});

test('合成一段的镜头，各用同一个视频里自己的那一截；后来才合进来的先用地点图', async () => {
  const { episode, scene, shot, character, look } = await me.newReadyShot();
  const cast = [{ characterId: character.id, lookId: look.id }];
  const fill = async (durationMs: number) =>
    me.saveShot(await me.newShot(scene.id), { cast, action: '转身', durationMs });
  await me.saveShot(shot, { durationMs: 2000 });
  const second = await fill(3000);
  const third = await fill(4000);
  const join = (one: Shot) =>
    studio.db
      .updateTable('shots')
      .set({ segment_id: shot.segment.id })
      .where('id', '=', one.id)
      .execute();
  await join(second);
  const job = await generate(await me.readShot(shot.id));
  await join(third);
  const { shots } = await read(episode.id);
  expect(shots.map(({ picture }) => picture)).toMatchObject([
    { kind: 'video', jobId: job.id, fromMs: 0, toMs: 2000 },
    { kind: 'video', jobId: job.id, fromMs: 2000, toMs: 5000 },
    { kind: 'still' },
  ]);
  expect(shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [0, 2000],
    [2000, 5000],
    [5000, 9000],
  ]);
});

test('按场的先后排，写明每一场从哪里到哪里；没有镜头的场不算；正在生成的标出来', async () => {
  const { episode, location, shot, scene } = await me.newReadyShot();
  await me.newScene(episode.id, location.id, '清晨');
  const last = await me.newScene(episode.id, location.id, '正午');
  const inLast = await me.newShot(last.id);
  const added = await me.newShot(scene.id);
  await me.submitVideo(shot);
  const { scenes, shots } = await read(episode.id);
  expect(scenes).toMatchObject([
    { label: '第 1 场 · 旧站台 · 雨夜', location: '旧站台', startMs: 0, endMs: 10_000 },
    { label: '第 3 场 · 旧站台 · 正午', startMs: 10_000, endMs: 15_000 },
  ]);
  expect(shots.map(({ shotId }) => shotId)).toEqual([shot.id, added.id, inLast.id]);
  expect(shots[0]).toMatchObject({ state: 'busy', active: 'busy' });
  await completeJobs(studio);
});

test('60 个镜头、每个 6 个候选：查询次数和 12 个镜头时一样，也不慢', async () => {
  const measure = async (shots: number) => {
    const own = await startStudio();
    onTestFinished(() => own.stop());
    const owner = await own.signedIn('owner', 'admin');
    await createManyWorks(own.db, { works: 1, episodes: 1, shots, candidates: 6 });
    // 有的过期，要逐个比较。
    await own.db.updateTable('shots').set({ action: '改过' }).where('number', '>', 1).execute();
    const { id } = await own.db.selectFrom('episodes').select('id').executeTakeFirstOrThrow();
    let timeline: EpisodeTimeline | undefined;
    const open = async () => {
      timeline = (await owner.send('GET', `/api/episodes/${id}/timeline`)).json();
    };
    await open();
    const queries = await countQueries(open);
    const start = performance.now();
    await open();
    return { shots: timeline?.shots.length, queries, ms: performance.now() - start };
  };
  const [small, large] = [await measure(12), await measure(60)];
  expect([small.shots, large.shots]).toEqual([12, 60]);
  expect(large.queries).toBe(small.queries);
  expect(large.ms).toBeLessThan(1500);
});
