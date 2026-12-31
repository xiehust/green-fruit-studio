import {
  type EpisodeCanvas,
  type EpisodeJobs,
  PREVIZ_CODE_MAX_LENGTH,
  type SegmentPreviz,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createManyWorks } from '../../../test/support/many-works.ts';
import { runBreakdowns, scriptClient } from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

const readCanvas = async (episodeId: string): Promise<EpisodeCanvas> => {
  const response = await me.send('GET', `/api/episodes/${episodeId}/canvas`);
  expect(response.statusCode).toBe(200);
  return response.json();
};

test('画布列出这一集用到的定稿，写明第几版、哪些图、什么音色；没用到的不列', async () => {
  const { work, episode, look, location, character, shot } = await me.newReadyShot({
    texts: ['好。'],
  });
  await me.newLook(character.id, '没用到的造型');
  await me.newLocation(work.id, '没用到的地点');
  const canvas = await readCanvas(episode.id);
  expect(canvas).toMatchObject({ aspectRatio: '9:16', script: null });
  expect(canvas.references).toEqual([
    {
      kind: 'look',
      id: look.id,
      name: '阿栀 · 校服',
      status: 'approved',
      approvedNumber: 1,
      images: look.images.map(({ id, purpose }) => ({ id, purpose })),
      voice: '青年女声·沉静',
    },
    expect.objectContaining({ kind: 'location', id: location.id, name: '旧站台', voice: null }),
  ]);
  const [scene] = canvas.episode.scenes;
  expect(scene?.locationId).toBe(location.id);
  expect(scene?.shots).toEqual([
    expect.objectContaining({ id: shot.id, segmentId: shot.segment.id, lookIds: [look.id] }),
  ]);
});

test('定稿之后又换了图，画布仍显示定稿里的图，并写明有改动；还没定稿时显示正在用的图', async () => {
  const { episode, location } = await me.newReadyShot();
  const wide = location.images[0]?.id;
  const changed = await me.upload(location, 'wide', { replaces: wide });
  const place = (await readCanvas(episode.id)).references.find(({ kind }) => kind === 'location');
  expect(place).toMatchObject({ status: 'changed', approvedNumber: 1 });
  expect(place?.images.map(({ id }) => id)).toEqual([wide]);
  expect(changed.images[0]?.id).not.toBe(wide);

  const story = await me.newStory();
  const draft = await me.upload(story.location, 'wide');
  const [only] = (await readCanvas(story.episode.id)).references;
  expect(only).toMatchObject({ status: 'none', approvedNumber: null });
  expect(only?.images.map(({ id }) => id)).toEqual([draft.images[0]?.id]);
});

test('每个镜头写明配音好了几句、有没有选用', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['好。', '走吧。'] });
  const progress = async () => (await readCanvas(episode.id)).progress.shots[0];
  expect(await progress()).toMatchObject({
    speech: { lines: 2, ready: 0 },
    candidates: 0,
    hasSelection: false,
  });
  await me.speak(shot.id);
  await completeJobs(studio);
  expect(await progress()).toMatchObject({ speech: { lines: 2, ready: 2 } });
  const { id: jobId } = await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  expect(await progress()).toMatchObject({ candidates: 1, hasSelection: false });
  await me.send('POST', `/api/segments/${shot.segment.id}/selection`, {
    body: { jobId, replaces: null },
  });
  expect(await progress()).toMatchObject({ stage: 'selected', hasSelection: true });
  // 选用之后改了内容：过期了，但还是选用着。
  await me.saveShot(await me.readShot(shot.id), { action: '转身走开' });
  expect(await progress()).toMatchObject({ stage: 'expired', hasSelection: true });
});

test('合成一段的镜头，各写明自己从那个视频的哪里开始，按生成时的时长算', async () => {
  const { episode, scene, shot, character, look } = await me.newReadyShot();
  const cast = [{ characterId: character.id, lookId: look.id }];
  const added = await me.newShot(scene.id);
  await studio.db
    .updateTable('shots')
    .set({ segment_id: shot.segment.id })
    .where('id', '=', added.id)
    .execute();
  await me.saveShot(await me.readShot(added.id), { cast, action: '转身', durationMs: 3000 });
  await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  const starts = async () =>
    (await readCanvas(episode.id)).progress.shots.map(({ videoAtMs, videoId }) => [
      videoAtMs,
      videoId !== null,
    ]);
  expect(await starts()).toEqual([
    [0, true],
    [shot.durationMs, true],
  ]);
  // 之后改了时长，画面在视频里的位置不变。
  await me.saveShot(await me.readShot(shot.id), { durationMs: 8000 });
  expect(await starts()).toEqual([
    [0, true],
    [shot.durationMs, true],
  ]);
});

const PREVIZ = "person('阿栀')\ncamera(1, { look: [0, 1, 0] })";
const savePreviz = async (segmentId: string, code: string, replaces: string | null = null) => {
  const response = await me.send('POST', `/api/segments/${segmentId}/previz`, {
    body: { requestId: crypto.randomUUID(), code, replaces },
  });
  expect(response.statusCode).toBe(200);
  return response.json<SegmentPreviz>().current?.id ?? null;
};

test('写明哪几段有正在用的白模；改了时长就说明对不上，去掉之后不再列；不带代码', async () => {
  const { episode, scene, shot } = await me.newStory();
  const other = await me.newShot(scene.id);
  const previzes = async () => (await readCanvas(episode.id)).previzes;
  expect(await previzes()).toEqual([]);
  const id = await savePreviz(shot.segment.id, PREVIZ);
  expect(await previzes()).toEqual([{ segmentId: shot.segment.id, mismatch: '' }]);

  await me.saveShot(await me.readShot(shot.id), { durationMs: 4000 });
  expect(await previzes()).toEqual([
    { segmentId: shot.segment.id, mismatch: '白模是 5 秒，这一段现在是 4 秒' },
  ]);
  // 别的段不受影响，也没有列出来。
  await me.saveShot(await me.readShot(other.id), { durationMs: 8000 });
  expect(await previzes()).toHaveLength(1);

  const body = { previzId: null, replaces: id };
  await me.send('POST', `/api/segments/${shot.segment.id}/previz/choice`, { body });
  expect(await previzes()).toEqual([]);
});

test('合成一段的只列一份，按整段的切法比；拆开之后就没有了', async () => {
  const { episode, scene, shot } = await me.newStory();
  const next = await me.newShot(scene.id);
  const regroup = (segments: string[], groups: string[][]) =>
    me.send('POST', '/api/segments/regroup', { body: { segments, groups } });
  await regroup([shot.segment.id, next.segment.id], [[shot.id, next.id]]);
  const { segment } = await me.readShot(shot.id);
  await savePreviz(segment.id, `${PREVIZ}\ncamera(2, { look: [0, 1, 0] })`);
  const previzes = async () => (await readCanvas(episode.id)).previzes;
  expect(await previzes()).toEqual([{ segmentId: segment.id, mismatch: '' }]);
  // 总长没有变，切镜的时间变了，一样不能用。
  await me.saveShot(await me.readShot(shot.id), { durationMs: 4000 });
  await me.saveShot(await me.readShot(next.id), { durationMs: 6000 });
  expect(await previzes()).toEqual([
    { segmentId: segment.id, mismatch: '做好白模之后，这一段切镜的时间变过' },
  ]);
  await regroup([segment.id], [[shot.id], [next.id]]);
  expect(await previzes()).toEqual([]);
});

test('由剧本建好的集，写上剧本开头的几句，和是剧本里的哪一集', async () => {
  const script = scriptClient(me);
  const work = await script.newWork();
  const { episodes } = await script.paste(
    work.id,
    '第1集 重逢\n1-1 旧站台 夜 外\n雨夜的旧站台只亮着一盏灯。\n阿栀：你来了。',
  );
  const id = episodes[0]?.id ?? '';
  await script.submit(work.id, [id]);
  await runBreakdowns(studio);
  const episode = await script.confirm(await script.latest(id));
  const canvas = await readCanvas(episode.id);
  expect(canvas.script?.id).toBe(id);
  expect(canvas.script?.excerpt).toBe('雨夜的旧站台只亮着一盏灯。 阿栀：你来了。');
  // 默认造型和地点都还没有图，也没有定稿。
  expect(canvas.references.map(({ status, images }) => [status, images])).toEqual([
    ['none', []],
    ['none', []],
  ]);
});

test('任务只列这一集还没有结束的，和等人处理的', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['好。'] });
  const other = await me.newReadyShot({ texts: ['别的作品'] });
  await me.speak(other.shot.id);
  const read = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/jobs`)).json<EpisodeJobs>();
  expect(await read()).toEqual({ jobs: [], workerRunning: false });
  await me.speak(shot.id);
  expect((await read()).jobs).toEqual([
    expect.objectContaining({ kind: 'speech', status: 'queued', shotId: shot.id }),
  ]);
  await completeJobs(studio);
  expect((await read()).jobs).toEqual([]);
});

test('没有登录不能看；没有这一集时说明', async () => {
  const { episode } = await me.newStory();
  for (const what of ['canvas', 'jobs']) {
    const url = `/api/episodes/${episode.id}/${what}`;
    expect((await studio.browser().send('GET', url)).statusCode).toBe(401);
    const missing = await me.send('GET', `/api/episodes/${crypto.randomUUID()}/${what}`);
    expect([missing.statusCode, missing.json().message]).toEqual([404, '没有这一集']);
  }
});

/** 打开一次，数一共查了几次数据库。 */
async function measure(episodeId: string) {
  const original = pg.Client.prototype.query;
  let queries = 0;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    queries += 1;
    return (original as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  const start = performance.now();
  try {
    const canvas = await readCanvas(episodeId);
    return { canvas, queries, ms: performance.now() - start };
  } finally {
    pg.Client.prototype.query = original;
  }
}

/** 每一段都放一份写到最长的白模。 */
const addPrevizes = () =>
  sql`
    with files as (
      insert into media_files (id, request_id, work_id, content_type, byte_size)
      select id, uuidv7(), work_id, 'application/x-previz', 1 from segments returning id, work_id
    )
    insert into previzes (request_id, work_id, segment_id, number, code, shots, people, beats, track_id)
    select uuidv7(), work_id, id, 1, repeat('长', ${PREVIZ_CODE_MAX_LENGTH}), '[]', '[]', '[]', id
    from files`.execute(studio.db);

test('60 个镜头和 4 个镜头，打开画布查询的次数一样', async () => {
  await createManyWorks(studio.db, { works: 1, episodes: 1, shots: 4 });
  const small = await studio.db.selectFrom('episodes').select('id').executeTakeFirstOrThrow();
  await addPrevizes();
  const few = await measure(small.id);
  expect(few.canvas.progress.shots).toHaveLength(4);
  await studio.stop();

  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  await createManyWorks(studio.db, { works: 1, episodes: 1, shots: 60 });
  const large = await studio.db.selectFrom('episodes').select('id').executeTakeFirstOrThrow();
  await addPrevizes();
  await measure(large.id);
  const many = await measure(large.id);
  expect(many.canvas.progress.shots).toHaveLength(60);
  expect(many.canvas.previzes).toHaveLength(60);
  // 代码不读出来。
  expect(JSON.stringify(many.canvas)).not.toContain('长长');
  expect(many.queries).toBe(few.queries);
  // 开发机上约 50 毫秒，CI 慢得多，所以放宽。真正防止变慢的是上面的查询次数。
  expect(many.ms).toBeLessThan(1000);
});
