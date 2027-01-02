import {
  applyFinal,
  type EpisodeProgress,
  type FinalView,
  type ImportedVideo,
  type Shot,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { makeVideo } from '../../../test/support/videos.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { completeJobs, expectRecordsHaveFiles, mediaFiles, settingsClient } from './support.ts';

// 真的检查和转换视频。
vi.setConfig({ testTimeout: 60_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let agent: AgentClient;
/** 竖的，和测试里的作品一样。 */
let video: Buffer;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  agent = await connectAgent(studio);
  video = await makeVideo({ size: '360x640', seconds: 3 });
});
afterAll(async () => {
  await agent.leave();
  await studio.stop();
});

const send = (
  shot: Pick<Shot, 'id'>,
  {
    bytes = video,
    requestId = crypto.randomUUID() as string,
    name = '海边 第 3 条.mp4',
  }: { bytes?: Buffer; requestId?: string; name?: string } = {},
) =>
  me.send('POST', `/api/shots/${shot.id}/videos?${new URLSearchParams({ requestId, name })}`, {
    body: bytes,
    headers: { 'content-type': 'application/octet-stream' },
  });
async function bring(shot: Pick<Shot, 'id'>, options?: Parameters<typeof send>[1]) {
  const response = await send(shot, options);
  expect(response.statusCode, response.body).toBe(201);
  return response.json<ImportedVideo>();
}
const select = async (shot: Shot, jobId: string) =>
  me.send('POST', `/api/segments/${shot.segment.id}/selection`, {
    body: { jobId, replaces: null },
  });
const view = async (episodeId: string): Promise<FinalView> =>
  (await me.send('GET', `/api/episodes/${episodeId}/final`)).json();

test('导入：没有预算、没有定稿也行，是一个成功的候选，不花钱；能选用，成片里就是它', async () => {
  const { shot, episode } = await me.newStory();
  const made = await bring(shot);
  expect(made).toMatchObject({
    ...{ durationMs: 3000, width: 360, height: 640, frameRate: 24, isOriginal: true },
  });
  const { candidates, jobs, spending } = await me.shotJobs(shot.id);
  expect(candidates).toMatchObject([
    {
      ...{ jobId: made.jobId, simulated: false, free: false, costCents: 0, expired: false },
      ...{ imported: { name: '海边 第 3 条.mp4', isOriginal: true }, modelLabel: '导入的' },
      ...{ prompt: '', approvals: [], content: [], captions: [], frameRate: 24 },
    },
  ]);
  expect(jobs).toMatchObject([
    { kind: 'video', status: 'succeeded', uploaded: true, costCents: 0, mode: null },
  ]);
  expect(jobs[0]?.events).toMatchObject([{ by: 'owner' }]);
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  // 不自动选用。
  const progress = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/progress`)).json<EpisodeProgress>().shots[0];
  expect(await progress()).toMatchObject({ stage: 'to_select', onlyCandidate: made.jobId });
  expect((await select(shot, made.jobId)).statusCode).toBeLessThan(300);
  expect(await progress()).toMatchObject({ stage: 'selected' });
  const { timeline } = await view(episode.id);
  expect(timeline).toMatchObject({
    ...{ frameRate: 24, durationMs: 5000 },
    shots: [{ picture: { jobId: made.jobId, isUploaded: true, toMs: 3000, selected: true } }],
  });
  const media = await me.send('GET', `/api/media/${made.mediaId}`);
  expect([media.statusCode, media.headers['content-type']]).toEqual([200, 'video/mp4']);
  await expectRecordsHaveFiles(studio);
});

test('不会可能过期：改提示词、时长、台词，重新定稿都不影响；照提示词生成的照旧会', async () => {
  const { shot, location } = await me.newReadyShot({ texts: ['你来了。'] });
  const made = await bring(shot);
  await me.speak(shot.id);
  await completeJobs(studio);
  await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  const latest = await me.readShot(shot.id);
  await me.saveShot(latest, { action: '转身跑开', durationMs: 7000, lines: [] });
  const [old] = location.images;
  await me.approve(await me.upload(location, 'wide', { replaces: old?.id }));
  const { candidates } = await me.shotJobs(shot.id);
  expect(candidates.map(({ jobId, expired }) => [jobId === made.jobId, expired])).toEqual([
    [false, true],
    [true, false],
  ]);
});

test('同一个请求重试只有一个，不再处理一遍；编号用在别的作品上会拒绝', async () => {
  const { shot } = await me.newStory();
  const requestId = crypto.randomUUID();
  const both = await Promise.all([1, 2].map(() => send(shot, { requestId })));
  expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 201]);
  const again = await send(shot, { requestId, bytes: Buffer.from('断了一半') });
  expect([again.statusCode, again.json().jobId]).toEqual([200, both[0]?.json().jobId]);
  expect((await me.shotJobs(shot.id)).candidates).toHaveLength(1);
  const { shot: other } = await me.newStory();
  expect((await send(other, { requestId })).json().error).toBe('request_reused');
  const now = new Date(Date.now() + 48 * 60 * 60 * 1000);
  // 同时来的那一次多写的一份，由平常的清理去掉；用着的不动。
  await cleanMedia(studio.db, studio.media, { remove: true, now });
  await expectRecordsHaveFiles(studio);
});

test('不能用的写明哪里不对，什么都不留下；没有这个镜头的是 404', async () => {
  const { shot } = await me.newStory();
  const before = (await mediaFiles(studio)).length;
  for (const [bytes, why] of [
    [await makeVideo({ seconds: 1 }), '这部作品是竖的（9:16），这个视频是横的（640×360）'],
    [await makeRecording({ format: 'm4a' }), '只有声音，没有画面'],
    [video.subarray(0, video.length / 2), '不完整'],
    [Buffer.from('#EXTM3U\nhttp://127.0.0.1/a.ts'), '不是能识别的视频'],
  ] as const) {
    const response = await send(shot, { bytes });
    expect([response.statusCode, response.json()]).toEqual([
      400,
      { error: 'unsuitable_video', message: expect.stringContaining(why) },
    ]);
  }
  expect((await me.shotJobs(shot.id)).candidates).toEqual([]);
  expect(await mediaFiles(studio)).toHaveLength(before);
  expect((await send({ id: crypto.randomUUID() })).statusCode).toBe(404);
  expect((await send(shot, { name: ' ' })).statusCode).toBe(400);
});

test('合成一段的是整段的视频：各个镜头用自己的那一截；拆开之后留着，写明是导入的', async () => {
  const { scene, episode, shot: first } = await me.newStory();
  const second = await me.newShot(scene.id);
  for (const { id } of [first, second]) {
    await me.saveShot(await me.readShot(id), { durationMs: 2000 });
  }
  const regroup = (segments: string[], groups: string[][]) =>
    me.post('/api/segments/regroup', { segments, groups });
  await regroup([first.segment.id, second.segment.id], [[first.id, second.id]]);
  const joined = await me.readShot(first.id);
  const made = await bring(second);
  expect((await select(joined, made.jobId)).statusCode).toBeLessThan(300);
  const { timeline } = await view(episode.id);
  expect(timeline.shots.map(({ picture }) => picture)).toMatchObject([
    { jobId: made.jobId, fromMs: 0, toMs: 2000 },
    { jobId: made.jobId, fromMs: 2000, toMs: 3000 },
  ]);
  await regroup([joined.segment.id], [[first.id], [second.id]]);
  expect((await me.shotJobs(second.id)).retired).toMatchObject([
    { jobId: made.jobId, isImported: true, costCents: 0 },
  ]);
});

test('看过的报价不因为导入作废；导入之后的批量不再拍它；数据库只认真的没有花钱的', async () => {
  const { shot, work } = await me.newReadyShot();
  const seen = (await me.preview(shot)).quote?.fingerprint;
  const made = await bring(shot);
  expect((await me.preview(shot)).quote?.fingerprint).toBe(seen);
  const change = (fields: Record<string, unknown>) =>
    studio.db
      .updateTable('jobs')
      .set(fields as never)
      .where('id', '=', made.jobId)
      .execute();
  await expect(change({ cost_cents: 100 })).rejects.toThrow('jobs_imported_check');
  await expect(change({ status: 'queued' })).rejects.toThrow();
  const { rows } = await studio.pool.query(
    'select video_mode, provider_id from jobs where work_id = $1',
    [work.id],
  );
  expect(rows).toEqual([{ video_mode: null, provider_id: null }]);
});

test('删掉镜头：记录和文件还在，写明是导入的', async () => {
  const { shot, work } = await me.newStory();
  const made = await bring(shot);
  const removed = await me.send('DELETE', `/api/shots/${shot.id}`);
  expect(removed.statusCode, removed.body).toBe(204);
  const jobs = (await me.send('GET', `/api/works/${work.id}/jobs`)).body;
  expect(jobs).toContain(made.jobId);
  expect(await mediaFiles(studio)).toContain(made.mediaId);
});

test('归档的作品不能导入；删掉作品，文件也没有了', async () => {
  const { shot, work } = await me.newStory();
  const made = await bring(shot);
  await me.send('POST', '/api/works/archive', { body: { workIds: [work.id] } });
  const refused = await send(shot);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  const removed = await me.send('POST', `/api/works/${work.id}/deletion`, {
    body: { name: work.name },
  });
  expect(removed.statusCode).toBe(204);
  await expect.poll(() => mediaFiles(studio)).not.toContain(made.mediaId);
});

test('agent：主人说过才导；是他读来的文件；同一个文件再来一次不多一份；选用照旧要主人说过', async () => {
  const { shot, work } = await me.newStory();
  const file = { name: '海边.mp4', content: video };
  const bring = (input: object, given = file) =>
    agent.tryUse('import_videos', input, crypto.randomUUID(), given);
  const videos = [{ shotId: shot.id, file: file.name }];
  const unasked = await bring({ videos, owner_words: '' });
  expect([unasked.isError, (await me.shotJobs(shot.id)).candidates.length]).toEqual([true, 0]);
  const made = await bring({ videos, owner_words: '把海边这条放进镜头 1' });
  expect([made.isError, made.text]).toEqual([false, expect.stringContaining('是候选 1')]);
  // 文件名是主人电脑上的，只放在记录里给主人看。
  expect(made.text).not.toContain('海边');
  expect(made.data).toMatchObject({ number: 1, seconds: 3, frameRate: 24, shotSeconds: 5 });
  const { candidates, jobs } = await me.shotJobs(shot.id);
  expect(candidates).toMatchObject([{ imported: { name: '海边.mp4' } }]);
  expect(jobs[0]?.origin).toMatchObject({ quote: '把海边这条放进镜头 1' });

  const again = await bring({ videos, owner_words: '再来一次' });
  expect(again.text).toContain('以前就导入过这个文件');
  expect((await me.shotJobs(shot.id)).candidates).toHaveLength(1);
  const activities = await studio.db
    .selectFrom('agent_activities')
    .select(['summary', 'status'])
    .where('work_id', '=', work.id)
    .execute();
  expect(activities).toEqual([
    { summary: expect.stringContaining('导入了你电脑上的视频“海边.mp4”'), status: 'done' },
  ]);

  // 旧的插件不会把文件一起交来。
  const old = await agent.tryUse('import_videos', { videos, owner_words: '导入' });
  expect([old.isError, old.text]).toEqual([true, expect.stringContaining('请主人新开一个对话')]);
  const choice = { videos: [{ shotId: shot.id, jobId: made.data.jobId, number: 1 }] };
  expect((await agent.tryUse('choose_candidate', choice)).isError).toBe(true);
  await agent.use('choose_candidate', { ...choice, owner_words: '就用这个' });
  expect((await me.shotJobs(shot.id)).selection?.jobId).toBe(made.data.jobId);
});

test('唱的台词：成片的歌一定，镜头页、进展和批量都不再催配音；没有视频的写明要导入；音乐不是歌时照旧', async () => {
  const { shot, work, episode } = await me.newReadyShot({ texts: ['雨停了。', '你还没有走。'] });
  const music = await me.send(
    'POST',
    `/api/works/${work.id}/musics?${new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨停之前' })}`,
    {
      body: await makeRecording({ format: 'mp3', seconds: 20 }),
      headers: { 'content-type': 'application/octet-stream' },
    },
  );
  const song = {
    ...{ musicId: music.json().id, fromMs: 0, volume: 100, ducks: false, fadesOut: false },
    role: 'song',
  };
  const lyrics = shot.lines.map(({ id }, index) => ({
    ...{ lineId: id, startMs: 1000 + index * 2000, endMs: 2800 + index * 2000 },
  }));
  let version = 1;
  const save = async (changes: object) => {
    const response = await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
      body: { version, saveId: crypto.randomUUID(), ...changes },
    });
    expect(response.statusCode, response.body).toBe(200);
    version = response.json().version;
  };
  const progress = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/progress`)).json<EpisodeProgress>().shots[0];
  expect(await progress()).toMatchObject({ stage: 'no_speech', speech: { lines: 2, ready: 0 } });

  await save({ music: song, lyrics });
  expect((await me.shotJobs(shot.id)).lines.map(({ sung }) => sung)).toEqual([true, true]);
  expect(await progress()).toMatchObject({
    stage: 'incomplete',
    reasons: [expect.stringContaining('请在别处拍好，再导入视频')],
    speech: { lines: 0 },
  });
  const quoted = await me.send('POST', '/api/batches/quote', {
    body: { scope: { kind: 'episode', id: episode.id } },
  });
  expect(quoted.body).not.toContain('还没有配音');

  const made = await bring(shot);
  await select(shot, made.jobId);
  expect(await progress()).toMatchObject({ stage: 'selected' });
  // 别处的整集预演里，歌也是主声。
  const preview = (await me.send('GET', `/api/episodes/${episode.id}/timeline`)).json();
  expect(preview).toMatchObject({
    song: { startMs: 0, endMs: 5000 },
    shots: [{ endMs: 5000, lines: [{ sung: true, startMs: 1000, endMs: 2800 }, { sung: true }] }],
  });

  await save({ music: { ...song, role: undefined } });
  expect((await me.shotJobs(shot.id)).lines.map(({ sung }) => sung)).toEqual([false, false]);
});

test('唱的词在画外：照平常的办法拍，发出去的没有这一句，不用配音也不催；以前拍好的不算过期；画面里在唱的照旧挡着', async () => {
  const { shot, work, episode } = await me.newReadyShot({ texts: ['你还没有走。'] });
  const [line] = shot.lines;
  const offscreen = (is: boolean) => ({
    lines: shot.lines.map((one) => ({ ...one, offscreen: is })),
  });
  await me.saveShot(shot, offscreen(true));
  // 标成唱的之前，照配音拍过一个。
  await me.speak(shot.id);
  await completeJobs(studio);
  await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨停之前' });
  const music = await me.send('POST', `/api/works/${work.id}/musics?${query}`, {
    body: await makeRecording({ format: 'mp3', seconds: 20 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const saved = await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
    body: {
      ...{ version: 1, saveId: crypto.randomUUID() },
      music: {
        ...{ musicId: music.json().id, fromMs: 0, volume: 100, ducks: false, fadesOut: false },
        role: 'song',
      },
      lyrics: [{ lineId: line?.id, startMs: 1000, endMs: 2500 }],
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const now = await me.readShot(shot.id);
  expect((await me.shotJobs(shot.id)).candidates).toMatchObject([{ expired: false }]);
  const preview = await me.preview(now);
  expect([preview.problems, preview.quote === null]).toEqual([[], false]);
  await me.submitVideo(now);
  await completeJobs(studio);
  const { candidates } = await me.shotJobs(shot.id);
  expect(candidates.map(({ expired }) => expired)).toEqual([false, false]);
  const sent = await studio.db
    .selectFrom('jobs')
    .select('input')
    .where('id', '=', candidates.at(0)?.jobId ?? '')
    .executeTakeFirstOrThrow();
  expect(JSON.stringify(sent.input)).not.toContain('你还没有走');
  // 字幕照歌出，名字也还在。
  const { cut, timeline } = await view(episode.id);
  const { shots } = applyFinal(timeline, cut);
  expect(shots[0]?.lines).toMatchObject([
    {
      text: '你还没有走。',
      character: expect.stringMatching(/./),
      sung: true,
      startMs: 1000,
      endMs: 2500,
    },
  ]);

  await me.saveShot(now, offscreen(false));
  const facing = await me.preview(await me.readShot(shot.id));
  expect(facing.problems).toEqual([expect.stringContaining('是画面里的人在唱')]);
});

test('正在把台词标成唱的时来提交：等它写完再看，内容变了就不提交，不白花钱', async () => {
  const { shot, work, episode } = await me.newReadyShot({ texts: ['雨停了。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  const ready = await me.readShot(shot.id);
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨停之前' });
  const music = await me.send('POST', `/api/works/${work.id}/musics?${query}`, {
    body: await makeRecording({ format: 'mp3', seconds: 20 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const [saved, submitted] = await slowly(studio.pool, 'insert on final_cuts', () =>
    overlap(
      () =>
        me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
          body: {
            ...{ version: 1, saveId: crypto.randomUUID() },
            music: {
              ...{ musicId: music.json().id, fromMs: 0, volume: 100, ducks: false },
              ...{ fadesOut: false, role: 'song' },
            },
            lyrics: [{ lineId: shot.lines[0]?.id, startMs: 1000, endMs: 2500 }],
          },
        }),
      () => me.trySubmitVideo(ready),
    ),
  );
  expect([saved.statusCode, saved.body]).toEqual([200, expect.anything()]);
  expect([submitted.statusCode, submitted.body]).toEqual([409, expect.anything()]);
  expect((await me.shotJobs(shot.id)).candidates).toEqual([]);
});

test('agent 剪：裁切对到帧、能多放，歌、唱的台词和片名一次写好；不对的写明；能改回去', async () => {
  const { shot, work, episode } = await me.newStory();
  const spoken = await me.newCharacter(work.id);
  const saved = await me.saveShot(shot, {
    durationMs: 2000,
    lines: [
      {
        ...{ id: crypto.randomUUID(), characterId: spoken.id, text: '雨停了。' },
        ...{ tone: '', offscreen: false },
      },
    ],
  });
  const made = await bring(shot);
  await select(shot, made.jobId);
  const read = async () => (await agent.use('read_final', { episodeId: episode.id })).data;
  const edit = async (fields: object, given?: { name: string; content: Buffer }) =>
    agent.tryUse(
      'edit_final',
      { episodeId: episode.id, version: (await read()).version, ...fields },
      crypto.randomUUID(),
      given,
    );
  const [line] = saved.lines;
  const sung = [{ lineId: line?.id, start: 0.5, end: 2.2 }];
  expect((await edit({ lyrics: sung })).text).toContain('role 写成 song');
  const songFile = {
    ...{ name: '雨停之前.mp3', content: await makeRecording({ format: 'mp3', seconds: 8 }) },
  };
  const put = { file: songFile.name, role: 'song' };
  const done = await edit({ music: put, lyrics: sung, owner_words: '用这首歌' }, songFile);
  expect([done.isError, done.text]).toEqual([false, expect.anything()]);

  const base = { shotId: shot.id, jobId: made.jobId };
  const titles = [
    { kind: 'title', text: '雨停之前', place: 'low', start: 0.5, end: 2 },
    { kind: 'credits', text: '作曲：某某', place: 'left', start: 1, end: 2.5 },
  ];
  const trimmed = await edit({ shots: [{ ...base, head: 0.3, length: 2.5 }], titles });
  expect([trimmed.isError, trimmed.text]).toEqual([false, expect.anything()]);
  // 0.3 秒最近的是第 7 帧。
  expect((await view(episode.id)).cut).toMatchObject({
    shots: [{ headMs: 292, tailMs: 2000 - 292 - 2500 }],
    titles: [
      { kind: 'title', startMs: 500 },
      { kind: 'credits', place: 'left' },
    ],
    lyrics: [{ startMs: 500, endMs: 2200 }],
    music: { role: 'song', volume: 100, ducks: false },
  });
  expect(await read()).toMatchObject({
    ...{ seconds: 2.5, frameRate: 24, music: { role: 'song', atSeconds: 0 } },
    shots: [{ start: 0, length: 2.5, imported: true, more: 1, sung: [{ start: 0.5, end: 2.2 }] }],
    titles: [{ text: '雨停之前', start: 0.5, end: 2 }, { text: '作曲：某某' }],
  });
  for (const [fields, why] of [
    [{ shots: [{ ...base, length: 3.5 }] }, '最多多放 1 秒'],
    [{ shots: [{ ...base, tail: 0.2, length: 1 }] }, '只能填一个'],
    [{ lyrics: [{ lineId: crypto.randomUUID(), start: 1, end: 2 }] }, '没有这句台词'],
    [{ lyrics: [{ lineId: line?.id, start: 2, end: 1 }] }, '唱完要在开口之后'],
    [{ titles: [{ ...titles[0], end: 0.6 }] }, '至少要显示 0.5 秒'],
    [{ music: { atSeconds: 60 } }, '成片只有 2.5 秒'],
  ] as const) {
    const refused = await edit(fields);
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining(why)]);
  }
  const last = await studio.db
    .selectFrom('agent_activities')
    .select(['id', 'summary'])
    .where('work_id', '=', work.id)
    .where('status', '=', 'done')
    .orderBy('created_at', 'desc')
    .executeTakeFirstOrThrow();
  expect(last.summary).toBe('改了成片的裁切、片名和片尾');
  expect(
    (await me.send('POST', `/api/agent/activities/${last.id}/undo`, { body: {} })).statusCode,
  ).toBe(200);
  expect((await view(episode.id)).cut).toMatchObject({ shots: [], titles: [] });
});

test('片名的图：要登录；字不对的拒绝；画出来和画面一样宽', async () => {
  const url = (text: string) =>
    `/api/captions/title?${new URLSearchParams({ text, kind: 'title', place: 'low', aspect: '16:9' })}`;
  expect((await studio.browser().send('GET', url('雨停之前'))).statusCode).toBe(401);
  const drawn = await me.send('GET', url('雨停之前'));
  expect([drawn.statusCode, drawn.headers['content-type']]).toEqual([200, 'image/png']);
  expect((await me.send('GET', url(' \n '))).statusCode).toBe(400);
  expect((await me.send('GET', url('长'.repeat(301)))).statusCode).toBe(400);
});
