import {
  type Character,
  describeGaps,
  type EpisodeProgress,
  type EpisodeTimeline,
  type FinalView,
  type Home,
  type MusicStudio,
  planFinal,
  type Reference,
  type SegmentPreviz,
  type Shot,
  type SongCut,
  type SongCutSaved,
  type VideoModelOption,
  type WorkSummary,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { addSong, cutClient, MV_SONG, newCut, newMv, timingOf } from '../../../test/support/mv.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { makeVideo } from '../../../test/support/videos.ts';
import { completeJobs, settingsClient } from './support.ts';

/** MV：一首歌、一集，镜头照歌切，见 ADR 0039。 */
vi.setConfig({ testTimeout: 60_000 });
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
  me = settingsClient(owner);
});
afterAll(() => studio.stop());

/** 一支选好歌的 MV。 */
async function start(options?: Parameters<typeof addSong>[3]) {
  const { work, episodeId } = await newMv(owner);
  const music = await addSong(studio, owner, work.id, options);
  const cut = cutClient(owner, episodeId);
  expect((await cut.choose(music.id)).statusCode).toBe(200);
  return { work, episodeId, music, cut };
}
const saved = (response: { statusCode: number; body: string; json: <T>() => T }): SongCutSaved => {
  expect(response.statusCode, response.body).toBe(200);
  return response.json<SongCutSaved>();
};
const get = async <T>(path: string) => (await owner.send('GET', path)).json<T>();
const shotOf = (id: string | undefined) => get<Shot>(`/api/shots/${id}`);
const starts = ({ shots }: { shots: { startMs: number }[] }) => shots.map(({ startMs }) => startMs);

test('新建 MV：一起建好唯一的一集，不能再加、挪和删；漫剧才有的事都说得出去哪里做', async () => {
  const { work, episodeId } = await newMv(owner);
  expect(work).toMatchObject({ kind: 'mv', aspectRatio: '16:9' });
  const summary = await get<WorkSummary>(`/api/works/${work.id}/summary`);
  expect(summary).toMatchObject({
    work: { kind: 'mv' },
    song: null,
    episodes: [{ id: episodeId }],
  });
  // 没收到回答再来一次的，还是那一部、那一集。
  const body = { ...work, requestId: crypto.randomUUID(), name: '重试', kind: 'mv' };
  const input = {
    ...{ requestId: body.requestId, name: '重试', kind: 'mv', aspectRatio: '16:9' },
    ...{ styleType: 'anime', styleDescription: '' },
  };
  const [one, two] = await Promise.all([
    owner.send('POST', '/api/works', { body: input }),
    owner.send('POST', '/api/works', { body: input }),
  ]);
  expect(one.json().id).toBe(two.json().id);
  expect((await get<WorkSummary>(`/api/works/${one.json().id}/summary`)).episodes).toHaveLength(1);

  const refused = async (method: 'POST' | 'DELETE' | 'PATCH', path: string, content?: object) => {
    const response = await owner.send(method, path, content ? { body: content } : {});
    expect(response.statusCode, response.body).toBe(409);
    return response.json().message as string;
  };
  const requestId = crypto.randomUUID();
  expect(await refused('POST', `/api/works/${work.id}/episodes`, { requestId, title: '' })).toMatch(
    /不分集/,
  );
  expect(await refused('DELETE', `/api/episodes/${episodeId}`)).toMatch(/不分集/);
  const script = { requestId, name: '剧本', text: '第1集\n1-1 站台 日\n△他走了。' };
  expect(await refused('POST', `/api/works/${work.id}/scripts`, script)).toMatch(/没有剧本/);
  const location = await me.newLocation(work.id);
  const scene = { requestId, locationId: location.id, time: '' };
  expect(await refused('POST', `/api/episodes/${episodeId}/scenes`, scene)).toMatch(/照歌切/);
  // 建好以后不能换成漫剧。
  const changed = await owner.send('PATCH', `/api/works/${work.id}`, {
    body: { version: work.version, saveId: crypto.randomUUID(), kind: 'series' },
  });
  expect(changed.statusCode).toBe(400);
});

test('照歌切：只写每个从哪里开始，首尾自己接上；整支预演照切点放，歌词整句出字幕，按段落分组', async () => {
  const { cut, episodeId, work, music } = await start();
  const empty = await cut.read();
  expect(empty).toMatchObject({
    version: 1,
    shots: [],
    timeline: null,
    song: { name: '海风电台' },
  });
  const given = [newCut(0), newCut(11_429), newCut(20_000), newCut(31_429), newCut(54_286)];
  const made = saved(await cut.write(empty, given));
  expect(made.shots.map(({ number, startMs, endMs }) => [number, startMs, endMs])).toEqual([
    [1, 0, 11_429],
    [2, 11_429, 20_000],
    [3, 20_000, 31_429],
    [4, 31_429, 54_286],
    [5, 54_286, 64_300],
  ]);
  // 没有地点时先建一个，主人再改。
  expect(made.locations).toMatchObject([{ name: '主要地点' }]);
  const timeline = await get<EpisodeTimeline>(`/api/episodes/${episodeId}/timeline`);
  expect(timeline).toMatchObject({
    ...{ followsSong: true, hasSong: true, durationMs: MV_SONG.durationMs, label: 'MV' },
    song: { mediaId: music.mediaId, startMs: 0, endMs: 64_300 },
  });
  expect(timeline.scenes.map(({ label, startMs }) => [label, startMs])).toEqual([
    ['前奏', 0],
    ['主歌', 11_429],
    ['副歌', 31_429],
    ['尾奏', 54_286],
  ]);
  // 第一句 11.2 秒就开口，算在第一个镜头上，唱完时已经是第二个镜头。
  expect(timeline.shots.map(({ lines }) => lines.map(({ text }) => text.slice(0, 3)))).toEqual([
    ['旧收音'],
    ['我把频'],
    ['海风路', '一句晚'],
    ['听我唱', '把灯塔', '你若在', '浪花替'],
    ['等到现'],
  ]);
  expect(timeline.shots[0]?.lines[0]).toMatchObject({ startMs: 11_200, endMs: 15_000, sung: true });
  // 做到哪里、上次在做什么，都看得到这一步。
  const progress = await get<EpisodeProgress>(`/api/episodes/${episodeId}/progress`);
  expect(progress.shots).toHaveLength(5);
  const home = await get<Home>(
    `/api/home?monthStart=${encodeURIComponent('2020-01-01T00:00:00+08:00')}`,
  );
  expect(home.works[0]).toMatchObject({ id: work.id, kind: 'mv', position: { shots: 5 } });
});

test('切得不对的不收，说得出是哪一个：不从头开始、太短、先后反了、超过歌的长度、写了两次', async () => {
  const { cut } = await start();
  const empty = await cut.read();
  const why = async (shots: object[], changes?: object) => {
    const response = await cut.write(empty, shots, changes);
    return [response.statusCode, response.json().message];
  };
  expect(await why([newCut(500)])).toEqual([400, expect.stringContaining('从 0 秒开始')]);
  expect(await why([newCut(0), newCut(900)])).toEqual([400, expect.stringContaining('0.9 秒')]);
  expect(await why([newCut(0), newCut(9000), newCut(5000)])).toEqual([
    400,
    expect.stringContaining('照先后写'),
  ]);
  expect(await why([newCut(0), newCut(70_000)])).toEqual([400, expect.stringContaining('64.3')]);
  const twice = newCut(0);
  expect(await why([twice, { ...twice, startMs: 9000 }])).toEqual([
    400,
    expect.stringContaining('写了两次'),
  ]);
  // 没有内容的，是以为它还在。
  const { content: _, ...gone } = newCut(0);
  expect(await why([gone])).toEqual([409, expect.stringContaining('别处删掉')]);
  const nobody = { singerId: crypto.randomUUID() };
  expect(await why([newCut(0, nobody)])).toEqual([400, expect.stringContaining('不在了')]);
  expect(await why([newCut(0)], { musicId: crypto.randomUUID() })).toEqual([
    409,
    expect.stringContaining('换过'),
  ]);
  expect((await cut.read()).shots).toEqual([]);
  // 没有对过歌词的歌能选，不能切。
  const other = await start({ isTimed: false });
  const refused = await other.cut.write(await other.cut.read(), [newCut(0)]);
  expect(refused.json().message).toContain('还没有对过歌词');
});

test('挪一条线只动左右两个；合起来再撤销，编号、画面、人和先后都回来；两边同时挪的后一个不算', async () => {
  const { cut, work } = await start();
  const person: Character = await me.newCharacter(work.id, '夏禾');
  const look: Reference = await me.newLook(person.id, '白裙');
  const first = saved(
    await cut.write(await cut.read(), [
      newCut(0),
      newCut(11_429, { singerId: person.id }),
      newCut(20_000, { content: { action: '天台上的风', size: 'medium' } }),
    ]),
  );
  // 在唱的人自动出场。
  expect(first.shots.map(({ cast }) => cast.map(({ lookId }) => lookId))).toEqual([
    [],
    [look.id],
    [],
  ]);
  const scene = (await shotOf(first.shots[2]?.id)).scene.id;
  const dusk = { version: 1, saveId: crypto.randomUUID(), time: '黄昏' };
  expect((await owner.send('PATCH', `/api/scenes/${scene}`, { body: dusk })).statusCode).toBe(200);
  const before = await shotOf(first.shots[2]?.id);
  const moved = saved(
    await cut.write(
      first,
      first.before.shots.length === 0
        ? first.shots.map(({ id, startMs, singerId, locationId }, index) => ({
            ...{ id, singerId, locationId },
            startMs: index === 1 ? 10_000 : startMs,
          }))
        : [],
    ),
  );
  expect(moved.shots.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [0, 10_000],
    [10_000, 20_000],
    [20_000, 64_300],
  ]);
  // 时长改了不算改过镜头的内容，写到一半的不会冲突。
  const after = await shotOf(first.shots[2]?.id);
  expect([after.version, after.saveId]).toEqual([before.version, before.saveId]);
  // 唱的前面多拍 0.3 秒。
  const singing = await shotOf(first.shots[1]?.id);
  expect(singing.durationMs).toBe(10_300);

  const [a, b, c] = moved.before.shots;
  const joined = saved(await cut.write(moved, [a, { ...b, startMs: 10_000 }] as object[]));
  expect(starts(joined)).toEqual([0, 10_000]);
  const undone = saved(await cut.write(joined, joined.before.shots));
  expect(undone.shots.map(({ id, number, action }) => [id, number, action])).toEqual(
    moved.shots.map(({ id, number, action }) => [id, number, action]),
  );
  const restored = await shotOf(c?.id);
  expect(restored).toMatchObject({ size: 'medium', scene: { time: '黄昏' } });

  // 照着旧的那一版再挪：不写，给出最新的。
  const late = await cut.write(joined, [a, b] as object[]);
  expect(late.json()).toMatchObject({
    error: 'version_conflict',
    latest: { version: undone.version },
  });
  // 没收到回答又来一次的，不算冲突，也不再做一遍。
  const saveId = crypto.randomUUID();
  const list = undone.before.shots;
  const once = saved(await cut.write(undone, list, { saveId }));
  const again = saved(await cut.write(undone, list, { saveId }));
  expect(again.version).toBe(once.version);
});

test('没收到回答又来一次的，拿到的还是写之前的那一版，撤销放得回去', async () => {
  const { cut, music, work } = await start();
  const three = saved(
    await cut.write(await cut.read(), [newCut(0), newCut(20_000), newCut(40_000)]),
  );
  const saveId = crypto.randomUUID();
  const list = three.before.shots.length === 0 ? three.shots.slice(0, 2).map(toInput) : [];
  const once = saved(await cut.write(three, list, { saveId }));
  const again = saved(await cut.write(three, list, { saveId }));
  expect(again.before).toEqual(once.before);
  expect(again.before.shots).toHaveLength(3);
  const undone = saved(await cut.write(again, again.before.shots));
  expect(undone.shots.map(({ action }) => action)).toEqual(three.shots.map(({ action }) => action));
  // 换歌也一样。
  const other = await addSong(studio, owner, work.id, { name: '二号' });
  const choiceId = crypto.randomUUID();
  const first = saved(await cut.choose(other.id, music.id, choiceId));
  const second = saved(await cut.choose(other.id, music.id, choiceId));
  expect(second.before).toEqual(first.before);
  expect(second.before).toMatchObject({ musicId: music.id, shots: [{}, {}, {}] });
});
const toInput = ({ id, startMs, singerId, locationId }: SongCut['shots'][number]) => ({
  ...{ id, startMs, singerId, locationId },
});

test('去掉镜头要写明看到的是什么样：别处刚加的、刚写过的、刚拍过的，一个都不悄悄去掉', async () => {
  const { cut } = await start();
  const seen = saved(await cut.write(await cut.read(), [newCut(0), newCut(20_000)]));
  const [a, b] = seen.shots.map(toInput) as [object, object];
  const removes = seen.shots.slice(1).map(({ id, seen: mark }) => ({ id, seen: mark }));
  // 别处加了一个。版本号是新的，可是没有写明要去掉它。
  const c = newCut(40_000);
  const now = saved(await cut.write(seen, [a, b, c]));
  const blind = await cut.write(now, [a, b], { removes: [] });
  expect([blind.statusCode, blind.json().message]).toEqual([
    409,
    expect.stringMatching(/镜头 3 .*没有改/),
  ]);
  expect(blind.json().latest.shots).toHaveLength(3);
  // 看过之后又写了画面，切点的版本没有变。
  const shot = await shotOf(seen.shots[1]?.id);
  const written = { version: shot.version, saveId: crypto.randomUUID(), lens: '长焦' };
  await owner.send('PATCH', `/api/shots/${shot.id}`, { body: written });
  const late = await cut.write(now, [a, c], { removes });
  expect(late.json().message).toMatch(/镜头 2 /);
  const fresh = await cut.read();
  // 只挪切点不影响。
  expect(saved(await cut.write(fresh, [a, c])).shots).toHaveLength(2);
});

test('撤销原样放回：站位、另选的模型、白模、拍过的和选用的都在，接着能用', async () => {
  const { work, episodeId } = await newMv(owner, { name: '放回来' });
  const cut = cutClient(owner, episodeId);
  await cut.choose((await addSong(studio, owner, work.id)).id);
  const place = await me.approve(await me.upload(await me.newLocation(work.id, '海边'), 'wide'));
  const made = saved(
    await cut.write(await cut.read(), [
      newCut(0, { locationId: place.id }),
      newCut(4200, { locationId: place.id }),
      newCut(8400, { locationId: place.id }),
    ]),
  );
  const shot = await shotOf(made.shots[1]?.id);
  const url = `/api/segments/${shot.segment.id}`;
  const stand = { version: 1, saveId: crypto.randomUUID(), blocking: '她站在左边，朝右' };
  expect((await owner.send('PATCH', url, { body: stand })).statusCode).toBe(200);
  const models = await get<VideoModelOption[]>('/api/video-models');
  const videoModel = models.filter(({ simulated }) => simulated).at(-1)?.id;
  const picked = { videoModel, replaces: null };
  expect((await owner.send('POST', `${url}/video-model`, { body: picked })).statusCode).toBe(200);
  const previz = {
    ...{ requestId: crypto.randomUUID(), replaces: null },
    code: "person('路人').walk([0, 2], [1, 0])\ncamera(1, { look: [0, 1, 0] })",
  };
  expect((await owner.send('POST', `${url}/previz`, { body: previz })).statusCode).toBeLessThan(
    300,
  );
  await me.submitVideo(shot);
  await completeJobs(studio);
  const { candidates } = await me.shotJobs(shot.id);
  const selection = { jobId: candidates[0]?.jobId, replaces: null };
  await owner.send('POST', `${url}/selection`, { body: selection });
  const before = await shotOf(shot.id);

  const now = await cut.read();
  const joined = saved(
    await cut.write(
      now,
      [0, 2].map((at) => toInput(now.shots[at] as never)),
    ),
  );
  expect(joined.shots).toHaveLength(2);
  const undone = saved(await cut.write(joined, joined.before.shots));
  expect(undone.shots.map(({ id, videos }) => [id, videos])).toEqual(
    now.shots.map(({ id, videos }) => [id, videos]),
  );
  const after = await shotOf(shot.id);
  expect(after).toEqual(before);
  expect(after.segment).toMatchObject({ blocking: '她站在左边，朝右', videoModel });
  const jobs = await me.shotJobs(shot.id);
  expect(jobs.selection?.jobId).toBe(candidates[0]?.jobId);
  expect(jobs.candidates).toHaveLength(1);
  const kept = await get<SegmentPreviz>(`${url}/previz`);
  expect(kept.current?.number).toBe(1);
});

test('换唱的人：自动加进画面的一起换掉，主人自己加的不动', async () => {
  const { cut, work } = await start();
  const people = await Promise.all(
    ['甲', '乙'].map(async (name) => {
      const person = await me.newCharacter(work.id, name);
      return { id: person.id, lookId: (await me.newLook(person.id, '便装')).id };
    }),
  );
  const [one, two] = people as [(typeof people)[0], (typeof people)[0]];
  let now: SongCut = saved(await cut.write(await cut.read(), [newCut(0), newCut(20_000)]));
  const sing = async (singerId: string | null) => {
    now = saved(
      await cut.write(
        now,
        now.shots.map((shot, at) => ({ ...toInput(shot), ...(at === 1 ? { singerId } : {}) })),
      ),
    );
    return now.shots[1]?.cast.map(({ characterId }) => characterId);
  };
  expect(await sing(one.id)).toEqual([one.id]);
  expect(await sing(two.id)).toEqual([two.id]);
  expect(await sing(null)).toEqual([]);
  const shot = await shotOf(now.shots[1]?.id);
  const cast = [{ characterId: one.id, lookId: one.lookId }];
  await owner.send('PATCH', `/api/shots/${shot.id}`, {
    body: { version: shot.version, saveId: crypto.randomUUID(), cast },
  });
  now = await cut.read();
  expect(await sing(one.id)).toEqual([one.id]);
  expect(await sing(two.id)).toEqual([one.id, two.id]);
  expect(await sing(null)).toEqual([one.id]);
});

test('导进来的唱的镜头：挪了还对得上的跟着对上，裁掉的开头能还回来；对不上、换了歌的写明要重拍', async () => {
  const { cut, work, music, episodeId } = await start();
  const person = await me.newCharacter(work.id, '夏禾');
  await me.newLook(person.id, '白裙');
  const made = saved(
    await cut.write(await cut.read(), [
      newCut(0),
      newCut(10_000, { singerId: person.id }),
      newCut(15_000),
    ]),
  );
  const shotId = made.shots[1]?.id ?? '';
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '唱的.mp4' });
  const imported = await owner.send('POST', `/api/shots/${shotId}/videos?${query}`, {
    body: await makeVideo({ seconds: 6 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(imported.statusCode, imported.body).toBe(201);
  const state = async () => {
    const view = await get<FinalView>(`/api/episodes/${episodeId}/final`);
    const { timeline } = planFinal(view.timeline, view.cut, view.musics);
    const picture = timeline.shots[1]?.picture;
    if (picture?.kind !== 'video') throw new Error('没有视频');
    return [picture.fromMs, picture.expired];
  };
  const moveTo = async (startMs: number, endMs = 15_000) => {
    const now = await cut.read();
    const list = now.shots.map((shot, at) => ({
      ...toInput(shot),
      startMs: [0, startMs, endMs][at],
    }));
    saved(await cut.write(now, list));
  };
  const whatOf = async () =>
    (await me.shotJobs(shotId)).candidates[0]?.changes.map(({ what }) => what).join() ?? '';
  expect(await state()).toEqual([0, false]);
  await moveTo(10_500);
  expect(await state()).toEqual([500, false]);
  await moveTo(9000, 14_000);
  expect(await state()).toEqual([0, true]);
  expect(await whatOf()).toMatch(/切点挪早了.*要重拍或者重新导入/);

  // 在别处拍的时候前面多留了 0.4 秒，开头裁掉它：挪早 0.3 秒，少裁一点就对上了。
  await moveTo(10_000);
  const { candidates } = await me.shotJobs(shotId);
  const view = await get<FinalView>(`/api/episodes/${episodeId}/final`);
  const trim = { shotId, jobId: candidates[0]?.jobId, headMs: 400, tailMs: 0, ownSound: null };
  await owner.send('PATCH', `/api/episodes/${episodeId}/final-cut`, {
    body: { version: view.cut.version, saveId: crypto.randomUUID(), shots: [trim] },
  });
  expect(await state()).toEqual([400, false]);
  await moveTo(9700, 14_700);
  expect(await state()).toEqual([100, false]);
  await moveTo(9000, 14_000);
  expect(await state()).toEqual([0, true]);
  await moveTo(10_000, 17_000);
  expect(await whatOf()).toContain('不够长');

  await moveTo(10_000);
  expect(await whatOf()).toBe('');
  const other = await addSong(studio, owner, work.id, { name: '二号' });
  await cut.choose(other.id, music.id);
  expect(await whatOf()).toMatch(/换了一首歌.*要重拍或者重新导入/);
  const gaps = await get<FinalView>(`/api/episodes/${episodeId}/final`);
  expect(
    describeGaps(gaps.timeline.shots, gaps.cut, planFinal(gaps.timeline, gaps.cut, gaps.musics)),
  ).toContain('可能过期');
  // 不唱的镜头只看够不够长，换歌不要紧。
  const now = await cut.read();
  saved(
    await cut.write(
      now,
      now.shots.map((shot) => ({ ...toInput(shot), singerId: null })),
    ),
  );
  expect(await whatOf()).toBe('');
});

test('换过去再换回来，切点和音量原样；自己挪过之后才重新算；没对过歌词就换的，对好之后能重新挪', async () => {
  const { cut, work, music, episodeId } = await start();
  const made = saved(
    await cut.write(await cut.read(), [newCut(0), newCut(20_123), newCut(41_777), newCut(55_001)]),
  );
  const view = await get<FinalView>(`/api/episodes/${episodeId}/final`);
  await owner.send('PATCH', `/api/episodes/${episodeId}/final-cut`, {
    body: {
      ...{ version: view.cut.version, saveId: crypto.randomUUID() },
      music: { ...view.cut.music, volume: 60 },
    },
  });
  const short = { durationMs: 9000, lines: [['Verse', '很短', 1000, 3000]] } as never;
  const wrong = await addSong(studio, owner, work.id, { name: '选错的', song: short });
  const second = await addSong(studio, owner, work.id, { name: '二号' });
  await cut.choose(wrong.id, music.id);
  await cut.choose(second.id, wrong.id);
  const back = saved(await cut.choose(music.id, second.id));
  expect(starts(back)).toEqual(starts(made));
  const after = await get<FinalView>(`/api/episodes/${episodeId}/final`);
  expect(after.cut.music).toMatchObject({ musicId: music.id, volume: 60, role: 'song' });

  // 太短的歌里每个都不到一秒，照样能合起来、改谁在唱。
  const many = saved(
    await cut.write(
      back,
      [
        ...back.shots.map(toInput),
        ...[3000, 6000, 9000, 12_000, 15_000, 24_000, 28_000, 33_000].map((at) => newCut(at)),
      ].sort((one, other) => one.startMs - other.startMs),
    ),
  );
  const squeezed = saved(await cut.choose(wrong.id, music.id));
  expect(squeezed.shots.every(({ startMs, endMs }) => endMs - startMs < 1000)).toBe(true);
  const joined = saved(await cut.write(squeezed, squeezed.shots.slice(0, -1).map(toInput)));
  expect(joined.shots).toHaveLength(many.shots.length - 1);
  const shorter = joined.shots.map((shot, at) => ({
    ...toInput(shot),
    startMs: shot.startMs + (at === 1 ? 100 : 0),
  }));
  expect((await cut.write(joined, shorter)).json().message).toContain('至少要');

  // 第二版前奏长 12 秒，换的时候还没有对过歌词。
  const other = await start();
  const first = saved(
    await other.cut.write(await other.cut.read(), [newCut(0), newCut(21_000), newCut(42_100)]),
  );
  const late = {
    durationMs: 76_300,
    lines: MV_SONG.lines.map(([section, text, from, to]) => [
      ...[section, text, from + 12_000, to + 12_000],
    ]),
  } as unknown as typeof MV_SONG;
  const untimed = await addSong(studio, owner, other.work.id, { song: late, isTimed: false });
  const rough = saved(await other.cut.choose(untimed.id, other.music.id));
  const mv = async () => (await get<MusicStudio>(`/api/works/${other.work.id}/music`)).mv;
  expect(await mv()).toMatchObject({ canRealign: true, previousMusicId: other.music.id });
  const realign = () =>
    owner.send('POST', `${other.cut.url}/song`, {
      body: {
        ...{ musicId: untimed.id, replaces: untimed.id, realigns: true },
        saveId: crypto.randomUUID(),
      },
    });
  expect((await realign()).statusCode).toBe(409);
  await studio.db
    .insertInto('song_details')
    .values({
      ...{ media_id: untimed.mediaId, work_id: other.work.id, lyrics: '词' },
      timing: JSON.stringify(timingOf(late)),
    })
    .execute();
  const exact = saved(await realign());
  expect(Math.abs((rough.shots[1]?.startMs ?? 0) - 33_000)).toBeGreaterThan(3000);
  expect(Math.abs((exact.shots[1]?.startMs ?? 0) - 33_000)).toBeLessThan(450);
  expect(await mv()).toMatchObject({ canRealign: false });
  expect(starts(saved(await other.cut.choose(other.music.id, untimed.id)))).toEqual(starts(first));
});

test('两个人同时挪：真的一先一后，只有一个写得进去', async () => {
  const { cut } = await start();
  const now = saved(await cut.write(await cut.read(), [newCut(0), newCut(20_000)]));
  const list = (startMs: number) =>
    now.shots.map(({ id, singerId, locationId }, index) => ({
      ...{ id, singerId, locationId, startMs: index * startMs },
    }));
  await slowly(studio.pool, 'update on song_cuts', async () => {
    const [one, two] = await overlap(
      () => cut.write(now, list(15_000)),
      () => cut.write(now, list(25_000)),
    );
    expect([one.statusCode, two.statusCode].sort()).toEqual([200, 409]);
  });
  expect(starts(await cut.read())[1]).toBeOneOf([15_000, 25_000]);
});

test('换一首歌：同一份词的，切点跟着每句挪过去；不是的照比例；从成片页换不了', async () => {
  const { cut, work, music, episodeId } = await start();
  await cut.write(await cut.read(), [newCut(0), newCut(21_000), newCut(42_100)]);
  // 同一份词，每句都晚 4 秒，整首也长 4 秒。
  const later = {
    durationMs: 68_300,
    lines: MV_SONG.lines.map(
      ([section, text, startMs, endMs]): (typeof MV_SONG)['lines'][number] => [
        ...([section, text, startMs + 4000, endMs + 4000] as const),
      ],
    ),
  };
  const other = await addSong(studio, owner, work.id, { song: later, name: '第二版' });
  const same = saved(await cut.choose(other.id, music.id));
  expect(same.song?.musicId).toBe(other.id);
  // 吸到最近的小节线，所以差不到 0.4 秒。
  const [, second = 0, third = 0] = starts(same);
  expect([Math.abs(second - 25_000) <= 400, Math.abs(third - 46_100) <= 400]).toEqual([true, true]);
  expect(same.shots.at(-1)?.endMs).toBe(68_300);
  expect(same.before.musicId).toBe(music.id);

  const short = await addSong(studio, owner, work.id, {
    song: { durationMs: 2100, lines: [['Verse', '短', 100, 500]] },
    name: '太短的',
  });
  const squeezed = saved(await cut.choose(short.id, other.id));
  expect(squeezed.shots.map(({ startMs, endMs }) => endMs - startMs)).toEqual([700, 700, 700]);
  const stale = await cut.choose(music.id, music.id);
  expect(stale.json().message).toContain('别处换过');
  const back = saved(await cut.choose(music.id, short.id));
  expect(back.shots).toHaveLength(3);

  const view = await get<FinalView>(`/api/episodes/${episodeId}/final`);
  expect(view.cut.music).toMatchObject({ musicId: music.id, role: 'song' });
  for (const wrong of [
    null,
    { ...view.cut.music, musicId: other.id },
    { ...view.cut.music, atMs: 3000 },
  ]) {
    const response = await owner.send('PATCH', `/api/episodes/${episodeId}/final-cut`, {
      body: { version: view.cut.version, saveId: crypto.randomUUID(), music: wrong },
    });
    expect([response.statusCode, response.json().message]).toEqual([
      409,
      expect.stringContaining('“歌”那一步'),
    ]);
  }
  const quieter = await owner.send('PATCH', `/api/episodes/${episodeId}/final-cut`, {
    body: {
      ...{ version: view.cut.version, saveId: crypto.randomUUID() },
      music: { ...view.cut.music, volume: 80 },
    },
  });
  expect(quieter.statusCode).toBe(200);
  // 别的作品的歌不能用。
  const stranger = await start();
  const foreign = await cut.choose(stranger.music.id, music.id);
  expect(foreign.statusCode).toBe(400);
});

test('切点在拍好的范围里挪不算过期，只换一截放；盖不住才要重拍；有人在唱的先拦着不让拍', async () => {
  const { work, episodeId } = await newMv(owner, { name: '拍过的' });
  const song = await addSong(studio, owner, work.id);
  const cut = cutClient(owner, episodeId);
  await cut.choose(song.id);
  const location = await me.newLocation(work.id, '海边');
  await me.approve(await me.upload(location, 'wide'));
  const person = await me.newCharacter(work.id, '夏禾');
  const made = saved(
    await cut.write(await cut.read(), [
      newCut(0),
      newCut(4200),
      newCut(8400),
      newCut(20_000, { singerId: person.id }),
    ]),
  );
  const shot = await shotOf(made.shots[1]?.id);
  const singing = await shotOf(made.shots[3]?.id);
  const blocked = await me.preview(singing);
  expect(blocked.problems.join()).toMatch(/夏禾在唱.*改成不唱/);
  expect(blocked.quote).toBeNull();

  await me.submitVideo(shot);
  await completeJobs(studio);
  const pictureAt = async () => {
    const { shots } = await get<EpisodeTimeline>(`/api/episodes/${episodeId}/timeline`);
    const picture = shots[1]?.picture;
    return picture?.kind === 'video' ? [picture.fromMs, picture.toMs, picture.expired] : picture;
  };
  expect(await pictureAt()).toEqual([0, 4200, false]);
  const moveTo = async (startMs: number, endMs: number) => {
    const now = await cut.read();
    const list = now.shots.map(({ id, singerId, locationId }, index) => ({
      ...{ id, singerId, locationId },
      startMs: [0, startMs, endMs, 20_000][index],
    }));
    saved(await cut.write(now, list));
  };
  // 开头晚了半秒，画面也从半秒后放起，和歌还是对得上。
  await moveTo(4700, 8900);
  expect(await pictureAt()).toEqual([500, 4700, false]);
  await moveTo(4200, 12_000);
  expect(await pictureAt()).toEqual([0, 5000, true]);
  const { candidates } = await me.shotJobs(shot.id);
  expect(candidates[0]?.changes.map(({ what }) => what)).toEqual(['切点挪了，拍好的视频不够长']);
});

const retime = (musicId: string, time: object, was = { startMs: 11_200, endMs: 15_000 }) =>
  owner.send('PATCH', `/api/musics/${musicId}/lines`, { body: { was, ...time } });

test('听着改一句几时唱：字幕跟着变，里面的字按比例挪；压到别的句子、别处先改过的不收', async () => {
  const { cut, music, episodeId } = await start();
  await cut.write(await cut.read(), [newCut(0)]);
  const time = { index: 0, startMs: 11_000, endMs: 14_800 };
  expect((await retime(music.id, time)).statusCode).toBe(200);
  // 没收到回答又来一次的，也算改好了。
  expect((await retime(music.id, time)).statusCode).toBe(200);
  const [line] = (await cut.read()).song?.timing?.lines ?? [];
  expect(line).toMatchObject({ startMs: 11_000, endMs: 14_800 });
  expect([line?.characters[0]?.startMs, line?.characters.at(-1)?.endMs]).toEqual([11_000, 14_800]);
  const { shots } = await get<EpisodeTimeline>(`/api/episodes/${episodeId}/timeline`);
  expect(shots[0]?.lines[0]).toMatchObject({ startMs: 11_000, endMs: 14_800 });
  const late = await retime(music.id, { ...time, startMs: 10_000 });
  expect([late.statusCode, late.json().message]).toEqual([
    409,
    expect.stringContaining('别处改过'),
  ]);
  const seen = { startMs: 11_000, endMs: 14_800 };
  const over = await retime(music.id, { ...time, endMs: 16_500 }, seen);
  expect([over.statusCode, over.json().message]).toEqual([400, '不能压到前一句或者后一句']);
  const untimed = await start({ isTimed: false });
  expect((await retime(untimed.music.id, time)).json().message).toContain('还没有对过歌词');
});

test('归档的 MV 不能挪切点、换歌，取回来就能；删掉作品时一起没有', async () => {
  const { cut, work, music } = await start();
  const now = saved(await cut.write(await cut.read(), [newCut(0), newCut(20_000)]));
  const other = await addSong(studio, owner, work.id, { name: '另一首' });
  const workIds = { body: { workIds: [work.id] } };
  expect((await owner.send('POST', '/api/works/archive', workIds)).statusCode).toBe(200);
  for (const refused of [
    await cut.write(now, now.before.shots),
    await cut.choose(other.id, music.id),
    await retime(music.id, { index: 0, startMs: 11_000, endMs: 15_000 }),
  ]) {
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  }
  expect((await cut.read()).version).toBe(now.version);
  expect((await owner.send('POST', '/api/works/restore', workIds)).statusCode).toBe(200);
  saved(await cut.choose(other.id, music.id));

  await owner.send('POST', '/api/works/archive', workIds);
  const gone = await owner.send('POST', `/api/works/${work.id}/deletion`, {
    body: { name: work.name },
  });
  expect(gone.statusCode, gone.body).toBeLessThan(300);
  const rows = await studio.db
    .selectFrom('song_spans')
    .select('shot_id')
    .where('work_id', '=', work.id)
    .execute();
  expect(rows).toEqual([]);
});
