import type { FinalView } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { addMusicMachine, LYRICS, musicClient } from '../../../test/support/music-client.ts';
import { receiveSong } from '../../../test/support/music-results.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

/** agent 出歌、看结果、选用。没有后台，做好的直接写进数据库。 */
vi.setConfig({ testTimeout: 60_000 });
/** 没有东西在听，所以只提交，不会真的做。 */
const MACHINE = 'http://127.0.0.1:9';
const SONG = { do: 'song', name: '信纸', lyrics: LYRICS, style: 'Mandarin ballad', count: 2 };
const YES = { owner_words: '就用这版词，出两首' };
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let agent: AgentClient;
let workId: string;

beforeEach(async () => {
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
  workId = (await settingsClient(owner).newWork()).id;
  agent = await connectAgent(studio);
});
afterEach(() => studio.stop());

test('没有填地址：说得出原因，只能由主人去填；词没有点头不能出，写错了段落说得出是哪一个', async () => {
  const said = await agent.use('read_music', { workId });
  expect(said.text).toContain('现在做不了歌和配乐');
  const without = await agent.tryUse('make_music', { workId, ...SONG, ...YES });
  expect([without.isError, without.text]).toEqual([true, expect.stringContaining('“模型”页')]);
  await addMusicMachine(owner, 'self_hosted_yue2', MACHINE);
  const unasked = await agent.tryUse('make_music', { workId, ...SONG, owner_words: '' });
  expect([unasked.isError, unasked.text]).toEqual([true, expect.stringContaining('主人')]);
  const wrong = { ...SONG, lyrics: '[主哥]\n晚风' };
  const refused = await agent.tryUse('make_music', { workId, ...wrong, ...YES });
  expect(refused.text).toContain('认不出段落“主哥”');
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toEqual([]);
});

test('出歌不用预算和批准，断线再来不多出；看得到哪里可疑；编号说反了不选，说对了放进音乐和成片', async () => {
  await addMusicMachine(owner, 'self_hosted_yue2', MACHINE);
  const callId = crypto.randomUUID();
  const made = await agent.use('make_music', { workId, ...SONG, ...YES }, callId);
  await agent.use('make_music', { workId, ...SONG, ...YES }, callId);
  expect(made.data.jobIds).toHaveLength(2);
  const jobs = await studio.db.selectFrom('jobs').selectAll().execute();
  expect(jobs.map(({ cost_cents, approval_id }) => [cost_cents, approval_id])).toEqual([
    [0, null],
    [0, null],
  ]);
  const [, second] = (await musicClient(owner, workId).read()).pieces;
  const jobId = second?.job.id ?? '';
  await receiveSong(studio, jobId, { unsure: '信纸' });
  const said = await agent.use('read_music', { workId });
  expect(
    said.data.pieces.map(({ number, state }: { number: number; state: string }) => [number, state]),
  ).toEqual([
    [1, '排队中'],
    [2, '完成'],
  ]);
  expect(said.data.pieces[1].unsure).toEqual(['把信纸吹开：可能“信纸”听成“心事”']);
  // 歌词和名字是作品里的内容，只在 data 里。
  expect(said.text).not.toMatch(/信纸|晚风/);
  expect(said.text).toContain('请主人在网页上听');

  const swapped = { workId, do: 'choose', jobId, number: 1, owner_words: '用 1 号' };
  expect((await agent.tryUse('make_music', swapped)).text).toContain('这一首是 2 号，不是 1');
  const used = await agent.use('make_music', { ...swapped, number: 2, owner_words: '用 2 号' });
  const again = await agent.use('make_music', { ...swapped, number: 2, owner_words: '用 2 号' });
  expect(again.data.musicId).toBe(used.data.musicId);
  const song = await agent.use('read_music', { workId, musicId: used.data.musicId });
  expect(song.data.lines[0]).toMatchObject({ section: 'Verse', text: '晚风绕过窗台' });
  const overview = (await owner.send('GET', `/api/agent?workId=${workId}`)).json();
  expect(overview.activities[0]).toMatchObject({
    summary: '选用了歌“信纸”的 2 号',
    target: { page: 'music', workId },
  });
  // 放进去之后，成片能用的就是它。
  await agent.use('show_owner', { target: { page: 'music', workId }, message: '听一听 2 号' });
});

test('给歌对歌词：在 studio 里出的不用再写词，上传的要写；正在对的不能再来一次', async () => {
  await addMusicMachine(owner, 'self_hosted_yue2', MACHINE);
  await agent.use('make_music', { workId, ...SONG, count: 1, ...YES });
  const [piece] = (await musicClient(owner, workId).read()).pieces;
  const jobId = piece?.job.id ?? '';
  await receiveSong(studio, jobId);
  const words = { owner_words: '用它拍 MV' };
  const { data } = await agent.use('make_music', {
    workId,
    do: 'choose',
    jobId,
    number: 1,
    ...words,
  });
  await agent.use('make_music', { workId, do: 'times', musicId: data.musicId, ...words });
  const twice = await agent.tryUse('make_music', {
    workId,
    do: 'times',
    musicId: data.musicId,
    ...words,
  });
  expect([twice.isError, twice.text]).toEqual([true, expect.stringContaining('正在对')]);
  const bare = await agent.tryUse('make_music', { workId, do: 'times', ...words });
  expect([bare.isError, bare.text]).toEqual([true, expect.stringContaining('musicId')]);
});

test('选用的歌设成这一集的歌：和歌词一样的台词自动有了时间，再来一次不动调过的；没有对过的说得出怎么办', async () => {
  const me = settingsClient(owner);
  const { episode, shot } = await me.newReadyShot({
    texts: ['晚风绕过窗台，', '等你靠岸', '走吧'],
  });
  const [first, second, third] = shot.lines.map(({ id }) => id);
  const songOf = episode.work.id;
  await addMusicMachine(owner, 'self_hosted_yue2', MACHINE);
  await agent.use('make_music', { ...SONG, workId: songOf, ...YES });
  const music = musicClient(owner, songOf);
  const [piece] = (await music.read()).pieces;
  await receiveSong(studio, piece?.job.id ?? '');
  const chosen = await music.choose(
    (await music.read()).pieces.find(({ job }) => job.id === piece?.job.id),
  );
  const view = async () =>
    (await owner.send('GET', `/api/episodes/${episode.id}/final`)).json<FinalView>();
  const edit = async (changes: object) =>
    agent.use('edit_final', {
      episodeId: episode.id,
      version: (await view()).cut.version,
      ...changes,
    });
  const read = await agent.use('read_final', { episodeId: episode.id });
  expect(read.data.musics).toEqual([expect.objectContaining({ musicId: chosen.id, timed: true })]);

  const done = await edit({ music: { musicId: chosen.id, role: 'song' } });
  expect(done.text).toContain('填上了 2 句');
  expect(done.data.notFound).toEqual([third]);
  // 每个字 50 毫秒，见 receiveSong。
  const filled = [
    { lineId: first, startMs: 0, endMs: 300 },
    { lineId: second, startMs: 550, endMs: 750 },
  ];
  expect((await view()).cut.lyrics).toEqual(filled);
  await edit({ lyrics: [{ lineId: first, start: 0.1, end: 0.4 }] });
  await edit({ music: { role: 'song' } });
  expect((await view()).cut.lyrics).toEqual([
    { lineId: first, startMs: 100, endMs: 400 },
    filled[1],
  ]);

  const plain = await music.upload(await makeRecording({ seconds: 3 }));
  const other = await edit({ music: { musicId: plain.id, role: 'song' } });
  expect(other.text).toContain('还没有对过歌词');
  // 时间还是照原来那首的，标出来，读的时候和网页上都提醒。
  expect((await view()).cut.lyrics.map(({ outdated }) => outdated)).toEqual([true, true]);
  const reminded = await agent.use('read_final', { episodeId: episode.id });
  expect(reminded.text).toContain('时间还是照原来那首歌的');
  expect(reminded.data.shots[0].sung[0]).toMatchObject({ lineId: first, outdated: true });
  expect((await view()).musics.map(({ phrases }) => phrases?.length ?? null)).toEqual([null, 3]);
  // 换回对过的那一首，全部照它的。
  await edit({ music: { musicId: chosen.id, role: 'song' } });
  expect((await view()).cut.lyrics).toEqual(filled);
});
