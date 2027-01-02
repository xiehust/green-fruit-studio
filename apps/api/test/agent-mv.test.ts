import type { Home, Shot, SongCut, SongCutSaved } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { addMusicMachine, LYRICS, musicClient } from '../../../test/support/music-client.ts';
import { receiveSong } from '../../../test/support/music-results.ts';
import { addSong, cutClient } from '../../../test/support/mv.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

/** agent 做一支 MV：建作品、选歌、照歌切，主人能一步一步改回去。 */
vi.setConfig({ testTimeout: 60_000 });
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof settingsClient>;
let agent: AgentClient;
beforeAll(async () => {
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
  me = settingsClient(owner);
  agent = await connectAgent(studio);
});
afterAll(() => studio.stop());

const WORK = { name: '海风电台', kind: 'mv', aspectRatio: '16:9', styleType: 'anime' };
/** agent 最近做的一步，由主人改回去。 */
async function undoLast(workId: string) {
  const { activities } = (await owner.send('GET', `/api/agent?workId=${workId}`)).json<{
    activities: { id: string; undo: string }[];
  }>();
  const last = activities.find(({ undo }) => undo === 'yes');
  return owner.send('POST', `/api/agent/activities/${last?.id}/undo`, {
    body: { accepted: [] },
  });
}
async function start() {
  const { data } = await agent.use('save_work', WORK);
  const workId = data.workId as string;
  const { data: work } = await agent.use('read_work', { workId });
  const episodeId = work.episodes[0].episodeId as string;
  return { workId, episodeId, cut: cutClient(owner, episodeId) };
}

test('从新建到切好：每一步都说得出下一步；上传的歌点名就用；切的时候程序核对，退回去写明是哪一个', async () => {
  const { workId, episodeId, cut } = await start();
  expect((await agent.use('read_work', { workId })).text).toContain('还没有选歌');
  expect((await agent.use('cut_song', { episodeId })).text).toContain('还没有选歌');
  const music = await addSong(studio, owner, workId);
  const said = { owner_words: '就用我上传的这首' };
  const used = await agent.use('make_music', { workId, do: 'choose', musicId: music.id, ...said });
  expect(used.text).toContain('cut_song');

  const person = await me.newCharacter(workId, '夏禾');
  const seen = await agent.use('cut_song', { episodeId });
  expect(seen.data.song.sections.map(({ label }: { label: string }) => label)).toEqual([
    ...['前奏', '主歌', '副歌', '尾奏'],
  ]);
  expect(seen.data.song.lines[0]).toEqual([11.2, 15, '旧收音机还在窗边转']);
  expect(seen.data.draft[0]).toBe(0);
  // 歌词是作品里的内容，只在 data 里。
  expect(seen.text).not.toContain('收音机');
  const { version } = seen.data;
  const shots = [
    { at: 0, action: '空的电台', size: 'wide' },
    { at: 11.429, action: '夏禾对着话筒唱', size: 'medium_close', singer: person.id },
    { at: 30.5, action: '海浪' },
  ];
  const tooLong = await agent.tryUse('cut_song', { episodeId, version, shots });
  expect([tooLong.isError, tooLong.text]).toEqual([true, expect.stringMatching(/第 2 个唱了/)]);
  const gap = await agent.tryUse('cut_song', { episodeId, version, shots: [{ at: 3 }] });
  expect(gap.text).toContain('从 0 秒开始');
  const good = [...shots.slice(0, 2), { at: 20.0, action: '夏禾回头' }, shots[2]];
  const made = await agent.use('cut_song', { episodeId, version, shots: good });
  expect(made.text).toContain('一共 4 个镜头');
  expect(made.data.shots[1]).toMatchObject({
    ...{ number: 2, at: 11.429, singer: '夏禾', location: '主要地点' },
    hears: '收音机还在窗边转／我把频道调到你那端',
  });
  expect((await cut.read()).shots).toHaveLength(4);

  // 只挪一个。
  const moved = await agent.use('cut_song', {
    ...{ episodeId, version: made.data.version },
    moves: [{ number: 3, at: 20.5, singer: person.id }],
  });
  expect(moved.data.shots.map(({ at }: { at: number }) => at)).toEqual([0, 11.429, 20.5, 30.5]);
  const late = await agent.tryUse('cut_song', {
    ...{ episodeId, version: made.data.version },
    moves: [{ number: 3, at: 21 }],
  });
  expect([late.isError, late.text]).toEqual([true, expect.stringContaining('别处改过')]);
  await agent.use('show_owner', { target: { page: 'cut', episodeId }, message: '听听看' });

  // 主人一步一步改回去，最后一个镜头也没有了。
  expect((await undoLast(workId)).statusCode).toBe(200);
  expect((await cut.read()).shots.map(({ startMs }) => startMs)).toEqual([
    0, 11_429, 20_000, 30_500,
  ]);
});

test('改回去：主人在新镜头上写过的不删；歌换过的也换回去，切点回到原来的地方', async () => {
  const { workId, episodeId, cut } = await start();
  const first = await addSong(studio, owner, workId, { name: '一号' });
  const second = await addSong(studio, owner, workId, { name: '二号' });
  const choose = (musicId: string) =>
    agent.use('make_music', { workId, do: 'choose', musicId, owner_words: '换这首' });
  await choose(first.id);
  const { version } = (await agent.use('cut_song', { episodeId })).data;
  await agent.use('cut_song', { episodeId, version, shots: [{ at: 0 }, { at: 20.123 }] });
  const saved = await cut.read();
  const shot = (await owner.send('GET', `/api/shots/${saved.shots[1]?.id}`)).json<Shot>();
  const edited = await owner.send('PATCH', `/api/shots/${shot.id}`, {
    body: { version: shot.version, saveId: crypto.randomUUID(), action: '主人自己写的' },
  });
  expect(edited.statusCode).toBe(200);
  const refused = await undoLast(workId);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('又写过内容'),
  ]);

  await choose(second.id);
  const moved = await cut.read();
  expect([moved.song?.name, moved.shots[1]?.startMs]).not.toEqual(['一号', 20_123]);
  expect((await undoLast(workId)).statusCode).toBe(200);
  const back = await cut.read();
  expect([back.song?.name, back.shots[1]?.startMs, back.shots[1]?.action]).toEqual([
    '一号',
    20_123,
    '主人自己写的',
  ]);
});

test('拍过的镜头不能悄悄去掉，要主人说过；不能在 MV 里加场、写台词；新建的能整部改回去', async () => {
  const { workId, episodeId, cut } = await start();
  await cut.choose((await addSong(studio, owner, workId)).id);
  const one = { id: crypto.randomUUID(), singerId: null, locationId: null, content: {} };
  const two = { ...one, id: crypto.randomUUID() };
  const response = await cut.write(await cut.read(), [
    { ...one, startMs: 0 },
    { ...two, startMs: 20_000 },
  ]);
  const made = response.json<SongCutSaved>();
  const shot = (await owner.send('GET', `/api/shots/${two.id}`)).json<Shot>();
  await studio.db
    .insertInto('jobs')
    .values({
      ...{ request_id: crypto.randomUUID(), request_item: '', work_id: workId, kind: 'video' },
      ...{ model: 'imported', model_label: '导入的', simulated: false, shot_number: shot.number },
      ...{ segment_id: shot.segment.id, shot_id: shot.id, input: JSON.stringify({}) },
      ...{ estimated_cents: 0, cost_cents: 0, cost_state: 'settled', status: 'succeeded' },
      created_by: (await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id,
    })
    .execute();
  const keep = { episodeId, version: made.version, shots: [{ at: 0, number: 1 }] };
  const refused = await agent.tryUse('cut_song', keep);
  expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/镜头 2 已经拍过/)]);
  const dropped = await agent.use('cut_song', { ...keep, owner_words: '第二个不要了' });
  expect(dropped.text).toContain('去掉了原来的镜头 2');
  const last = await cut.read();
  expect(last.shots).toHaveLength(1);

  // 主人写过画面的，换成全新的一版时要说一声，记录里也写明。
  const written = (await owner.send('GET', `/api/shots/${one.id}`)).json<Shot>();
  await owner.send('PATCH', `/api/shots/${one.id}`, {
    body: { version: written.version, saveId: crypto.randomUUID(), action: '主人写的画面' },
  });
  const whole = await agent.use('cut_song', {
    ...{ episodeId, version: last.version },
    shots: [{ at: 0 }, { at: 20 }, { at: 40 }],
  });
  expect(whole.text).toMatch(/去掉了原来的镜头 1，其中镜头 1 写过画面，告诉主人/);
  const { activities } = (await owner.send('GET', `/api/agent?workId=${workId}`)).json<{
    activities: { summary: string }[];
  }>();
  expect(activities[0]?.summary).toBe('照歌切了一版：3 个镜头，去掉了原来的镜头 1');
  expect((await undoLast(workId)).statusCode).toBe(200);
  expect((await cut.read()).shots).toMatchObject([{ number: 1, action: '主人写的画面' }]);

  const scene = { do: 'add_scene', episodeId, locationId: made.locations[0]?.id, time: '' };
  const added = await agent.tryUse('arrange_shots', { actions: [scene] });
  expect(added.text).toContain('照歌切');
  const { version } = (await owner.send('GET', `/api/shots/${one.id}`)).json<Shot>();
  const person = await me.newCharacter(workId);
  const lines = [{ characterId: person.id, text: '你好' }];
  const spoken = await agent.tryUse('edit_shot', {
    ...{ shotId: one.id, version, lines },
    owner_words: '加一句',
  });
  expect(spoken.text).toContain('词在歌里');

  const fresh = await start();
  expect((await undoLast(fresh.workId)).statusCode).toBe(200);
  const home = await owner.send(
    'GET',
    `/api/home?monthStart=${encodeURIComponent('2020-01-01T00:00:00+08:00')}`,
  );
  expect(home.json<Home>().works.some(({ id }) => id === fresh.workId)).toBe(false);
});

test('在 studio 里出的歌，选用的那一首就是这支 MV 的歌，不用再放进成片', async () => {
  const { workId, cut } = await start();
  await addMusicMachine(owner, 'self_hosted_yue2', 'http://127.0.0.1:9');
  const song = { do: 'song', name: '信纸', lyrics: LYRICS, style: 'ballad', count: 1 };
  await agent.use('make_music', { workId, ...song, owner_words: '就用这版词' });
  const [piece] = (await musicClient(owner, workId).read()).pieces;
  await receiveSong(studio, piece?.job.id ?? '');
  const chosen = { workId, do: 'choose', jobId: piece?.job.id, number: 1, owner_words: '用 1 号' };
  const used = await agent.use('make_music', chosen);
  expect(used.text).toContain('这支 MV 就用这首了');
  expect((await cut.read()) satisfies SongCut).toMatchObject({ song: { name: '信纸 · 1 号' } });
});
