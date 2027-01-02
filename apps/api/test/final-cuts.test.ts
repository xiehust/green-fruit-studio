import {
  type Episode,
  type FinalCut,
  type FinalView,
  type Line,
  type Music,
  type SegmentPreview,
  type Shot,
  seconds,
  suggestTimes,
  type TimelineShot,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { completeJobs, expectRecordsHaveFiles, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

const read = async (episodeId: string): Promise<FinalView> => {
  const response = await me.send('GET', `/api/episodes/${episodeId}/final`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const save = (cut: Pick<FinalCut, 'episodeId' | 'version'>, changes: object, saveId?: string) =>
  me.send('PATCH', `/api/episodes/${cut.episodeId}/final-cut`, {
    body: { version: cut.version, saveId: saveId ?? crypto.randomUUID(), ...changes },
  });
const saved = async (cut: Pick<FinalCut, 'episodeId' | 'version'>, changes: object) => {
  const response = await save(cut, changes);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<FinalCut>();
};
async function uploadMusic(
  workId: string,
  { bytes, name = '雨夜', requestId = crypto.randomUUID() as string } = {} as {
    bytes?: Buffer;
    name?: string;
    requestId?: string;
  },
) {
  const query = new URLSearchParams({ requestId, name });
  return me.send('POST', `/api/works/${workId}/musics?${query}`, {
    body: bytes ?? (await makeRecording({ format: 'mp3', seconds: 4 })),
    headers: { 'content-type': 'application/octet-stream' },
  });
}
async function generate(shot: Shot) {
  const job = await me.submitVideo(shot);
  await completeJobs(studio);
  return me.readJob(job.id);
}
const chosen = (music: Music) => ({
  music: { musicId: music.id, fromMs: 0, volume: 40, ducks: true, fadesOut: true },
});

test('每一个接口都要先登录', async () => {
  const id = crypto.randomUUID();
  const stranger = studio.browser();
  const headers = { 'content-type': 'application/octet-stream' };
  for (const [method, url, options] of [
    ['GET', `/api/episodes/${id}/final`, {}],
    ['PATCH', `/api/episodes/${id}/final-cut`, { body: {} }],
    ['POST', `/api/works/${id}/musics?requestId=${id}&name=x`, { body: Buffer.alloc(9), headers }],
    ['DELETE', `/api/musics/${id}`, {}],
    ['GET', '/api/captions?text=x&size=small&aspect=9:16', {}],
    ['GET', '/api/captions/label?aspect=9:16', {}],
  ] as const) {
    expect((await stranger.send(method, url, options)).statusCode, `${method} ${url}`).toBe(401);
  }
  expect((await me.send('GET', `/api/episodes/${id}/final`)).statusCode).toBe(404);
  expect((await save({ episodeId: id, version: 1 }, { fadesIn: true })).statusCode).toBe(404);
});

test('没有改过时是默认的；保存只改写了的；版本不对时返回最新的，自己的那次重试算成功', async () => {
  const { episode } = await me.newStory();
  const { cut } = await read(episode.id);
  expect(cut).toMatchObject({
    ...{ version: 1, music: null, fadesIn: false, labeled: true, shots: [] },
    captions: { shown: true, size: 'medium', place: 'low' },
  });
  const saveId = crypto.randomUUID();
  const first = await save(cut, { fadesIn: true }, saveId);
  expect(first.json()).toMatchObject({ version: 2, saveId, fadesIn: true, labeled: true });
  // 没收到回答，又发了一次一样的。
  expect((await save(cut, { fadesIn: true }, saveId)).statusCode).toBe(200);
  const stale = await save(cut, { labeled: false });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().latest).toMatchObject({ version: 2, saveId, labeled: true });
  const next = await saved({ episodeId: episode.id, version: 2 }, { labeled: false });
  expect(next).toMatchObject({ version: 3, fadesIn: true, labeled: false });
  // 两个窗口同时第一次保存，只有一个算数。
  const { episode: other } = await me.newStory();
  const fresh = { episodeId: other.id, version: 1 };
  const both = await Promise.all([save(fresh, { fadesIn: true }), save(fresh, { fadesOut: true })]);
  expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
});

test('裁切对各处的整集预演都有效；成片页拿到的是没有裁过的；换了候选就不用', async () => {
  const { episode, shot } = await me.newReadyShot();
  const first = await generate(shot);
  const { cut } = await read(episode.id);
  const trim = { shotId: shot.id, jobId: first.id, headMs: 1000, tailMs: 500, ownSound: false };
  await saved(cut, { shots: [trim] });
  const preview = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/timeline`)).json().shots[0];
  expect(await preview()).toMatchObject({ endMs: 3500, picture: { fromMs: 1000, toMs: 4500 } });
  expect((await read(episode.id)).timeline.shots[0]).toMatchObject({ endMs: 5000 });
  await generate(shot);
  expect(await preview()).toMatchObject({ endMs: 5000, picture: { fromMs: 0, toMs: 5000 } });
});

test('选了只放视频自己的声音：各处的整集预演、素材包和导出都照它；改了台词就不用，改回去还在', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['你来了。', '走吧。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  const job = await generate(await me.readShot(shot.id));
  const { cut, timeline } = await read(episode.id);
  const [before] = timeline.shots;
  const soundId = before?.lines[0]?.speech?.mediaId ?? '';
  // 模拟的视频不会比，所以照后台记下的样子写：第二句没有认出来，但估得出在哪里。
  const heard = { mediaId: null, startMs: 0, endMs: 0, alike: 0.3, missedMs: 900, foundAlike: 0 };
  const again = {
    recordedMs: 1000,
    distance: 0.9,
    stuckMs: 0,
    missedMs: 0,
    gaps: 0,
    isApart: true,
  };
  await studio.db
    .insertInto('heard_voices')
    .values({
      ...{ job_id: job.id, work_id: shot.work.id, version: 3, sound_id: soundId },
      ...{ extra_ms: 0, problem: '' },
      lines: JSON.stringify([
        { ...heard, lineId: shot.lines[0]?.id, respoken: { ...again, startMs: 320, endMs: 1500 } },
        { ...heard, lineId: shot.lines[1]?.id, respoken: { ...again, startMs: 2600, endMs: 5000 } },
      ]),
    })
    .execute();
  const own = async () => (await read(episode.id)).timeline.shots[0] as TimelineShot;
  expect(await own()).toMatchObject({
    ...{ voice: 'files', picture: { soundId: null, ownSoundId: soundId, videoMs: 5000 } },
    lines: [{ inVideo: { startMs: 320, endMs: 1500 } }, { inVideo: { startMs: 2600 } }],
  });
  const lines = suggestTimes([await own()]);
  await saved(cut, { voices: [{ jobId: job.id, use: 'video', lines }] });
  const preview = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/timeline`)).json().shots[0];
  expect(await preview()).toMatchObject({
    ...{ voice: 'chosen', endMs: 5200, picture: { soundId, toMs: 5000 } },
    lines: [
      { startMs: 320, endMs: 1500 },
      { startMs: 2600, endMs: 5000 },
    ],
  });
  expect((await own()).voice).toBe('files');

  const now = await me.readShot(shot.id);
  const [first, second] = now.lines as [Line, Line];
  const changed = await me.saveShot(now, { lines: [{ ...first, text: '你怎么来了。' }, second] });
  expect(await preview()).toMatchObject({ voice: 'files', picture: { soundId: null } });
  await me.saveShot(changed, { lines: [first, second] });
  expect((await preview()).voice).toBe('chosen');
});

test('台词说之前停多久：整集预演和发给模型的时间都跟着', async () => {
  const { episode, shot } = await me.newReadyShot({ texts: ['你来了。', '走吧。'] });
  const [first, second] = shot.lines as [Line, Line];
  await me.saveShot(shot, { lines: [first, { ...second, pauseMs: 1500 }] });
  await me.speak(shot.id);
  await completeJobs(studio);
  const [own] = (await read(episode.id)).timeline.shots;
  const [one, two] = own?.lines ?? [];
  expect(one?.startMs).toBe(300);
  expect(two?.startMs).toBe((one?.endMs ?? 0) + 1500);
  const url = `/api/segments/${shot.segment.id}/preview`;
  const { request } = (await me.send('GET', url)).json<SegmentPreview>();
  expect(request?.prompt).toContain(seconds(two?.startMs ?? 0));
});

test('上传音乐：转成立体声 WAV，能按位置读一段；重复的请求只有一段；用着的删不掉，换下来能删，文件也没有了', async () => {
  const { episode, work } = await me.newStory();
  const requestId = crypto.randomUUID();
  const response = await uploadMusic(work.id, { requestId });
  expect(response.statusCode, response.body).toBe(201);
  const music = response.json<Music>();
  expect(music).toMatchObject({ name: '雨夜', durationMs: expect.closeTo(4000, -2) });
  const again = await uploadMusic(work.id, { requestId });
  expect([again.statusCode, again.json().id]).toEqual([200, music.id]);

  const head = await me.send('GET', `/api/media/${music.mediaId}`, {
    headers: { range: 'bytes=0-43' },
  });
  expect(head.statusCode).toBe(206);
  const bytes = head.rawPayload;
  // 网页按“44 字节的文件头，每个采样 4 字节”来读。
  expect(bytes.toString('latin1', 36, 40)).toBe('data');
  expect([bytes.readUInt16LE(22), bytes.readUInt32LE(24), bytes.readUInt16LE(34)]).toEqual([
    2, 48_000, 16,
  ]);

  const { cut, musics } = await read(episode.id);
  expect(musics).toEqual([{ ...music, phrases: null }]);
  const using = await saved(cut, chosen(music));
  const refused = await me.send('DELETE', `/api/musics/${music.id}`);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'in_use']);
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await cleanMedia(studio.db, studio.media, { remove: true, now: later });
  await expectRecordsHaveFiles(studio);
  expect((await read(episode.id)).musics).toHaveLength(1);

  await saved(using, { music: null });
  expect((await me.send('DELETE', `/api/musics/${music.id}`)).statusCode).toBe(204);
  expect((await me.send('DELETE', `/api/musics/${music.id}`)).statusCode).toBe(204);
  expect((await me.send('GET', `/api/media/${music.mediaId}`)).statusCode).toBe(404);
  expect((await read(episode.id)).musics).toEqual([]);
  await expectRecordsHaveFiles(studio);
});

test('别的作品的音乐用不了，也看不到；编号用过的不给看是什么', async () => {
  const [mine, other] = [await me.newStory(), await me.newStory()];
  const requestId = crypto.randomUUID();
  const music = (await uploadMusic(other.work.id, { requestId })).json<Music>();
  const { cut, musics } = await read(mine.episode.id);
  expect(musics).toEqual([]);
  const refused = await save(cut, chosen(music));
  expect([refused.statusCode, refused.json().message]).toEqual([
    400,
    expect.stringContaining('已经删掉'),
  ]);
  expect((await read(mine.episode.id)).cut.version).toBe(1);
  const reused = await uploadMusic(mine.work.id, { requestId });
  expect(reused.statusCode).toBe(409);
  expect(reused.body).not.toContain(music.mediaId);
});

test('不是音乐的、太短的、没有内容的不收，不留下文件和记录', async () => {
  const { work } = await me.newStory();
  const count = async () =>
    (await studio.db.selectFrom('media_files').select('id').execute()).length;
  const before = await count();
  const short = await makeRecording({ seconds: 0.5 });
  for (const bytes of [Buffer.from('不是音乐'), short, Buffer.from('#EXTM3U\n/etc/passwd\n')]) {
    const response = await uploadMusic(work.id, { bytes });
    expect([response.statusCode, response.json().error]).toEqual([400, 'unsuitable_music']);
  }
  expect((await uploadMusic(crypto.randomUUID())).statusCode).toBe(404);
  expect((await uploadMusic(work.id, { name: ' ' })).statusCode).toBe(400);
  expect(await count()).toBe(before);
});

test('字幕是一张透明的图，和画面一样宽；太长、太多行、不认识的样子都不画', async () => {
  const caption = (text: string, rest = 'size=medium&aspect=9:16') =>
    me.send('GET', `/api/captions?text=${encodeURIComponent(text)}&${rest}`);
  const response = await caption('末班车，\n还有七分钟。😀');
  expect([response.statusCode, response.headers['content-type']]).toEqual([200, 'image/png']);
  expect(await sharp(response.rawPayload).metadata()).toMatchObject({ width: 1080, channels: 4 });
  for (const [text, rest] of [
    ['一\n二\n三', undefined],
    ['字'.repeat(400), undefined],
    ['一', 'size=huge&aspect=9:16'],
    ['一', 'size=small&aspect=4:3'],
    ['一', 'size=small&aspect=9:16&font=/etc/passwd'],
  ]) {
    expect((await caption(text as string, rest)).statusCode).toBe(400);
  }
  const label = await me.send('GET', '/api/captions/label?aspect=16:9');
  expect(label.headers['content-type']).toBe('image/png');
});

test('改成片也算改过这一集：首页会停在这里', async () => {
  const { episode, work } = await me.newStory();
  await me.newStory();
  const { cut } = await read(episode.id);
  await saved(cut, { fadesIn: true });
  const home = (await me.send('GET', '/api/home?monthStart=2026-01-01T00:00:00Z')).json();
  expect(home.works[0].id).toBe(work.id);
  expect(home.works[0].position.episode.id).toBe((episode as Episode).id);
});
