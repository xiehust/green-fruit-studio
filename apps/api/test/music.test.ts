import { existsSync } from 'node:fs';
import { transitions } from '@green-fruit/jobs';
import type { MusicStudio, Provider, Work } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addMusicMachine, LYRICS, musicClient } from '../../../test/support/music-client.ts';
import { receiveSong } from '../../../test/support/music-results.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { settingsClient } from './support.ts';

/** “音乐”页的接口。没有后台，做好的直接写进数据库；真的去做的在 apps/worker/test/music.test.ts。 */
vi.setConfig({ testTimeout: 60_000 });
/** 没有东西在听，所以只提交，不会真的做。 */
const MACHINE = 'http://127.0.0.1:9';
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof musicClient>;
let work: Work;
beforeEach(async () => {
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
  work = await settingsClient(owner).newWork();
  me = musicClient(owner, work.id);
});
afterEach(() => studio.stop());

const messageOf = async (response: ReturnType<typeof me.trySing>) => {
  const answer = await response;
  return [answer.statusCode, answer.json().message];
};
const addSinger = () => addMusicMachine(owner, 'self_hosted_yue2', MACHINE);

test('没有填地址、停用了的，说得出原因，不提交；填的地址整理过；每种只能有一个', async () => {
  const { models } = await me.read();
  expect(models.map(({ makes, free, cents }) => [makes, free, cents])).toEqual([
    ['song', true, 0],
    ['score', true, 0],
  ]);
  expect(models[0]?.problem).toContain('请管理员在“模型”页添加供应商“自部署 YuE2（歌）”');
  expect(await messageOf(me.trySing())).toEqual([409, models[0]?.problem]);
  const provider = await addMusicMachine(owner, 'self_hosted_yue2', `${MACHINE}/v1/songs/`);
  expect(provider.baseUrl).toBe(MACHINE);
  const again = await owner.send('POST', '/api/providers', {
    body: {
      ...{ requestId: crypto.randomUUID(), name: '又一台', protocol: 'self_hosted_yue2' },
      ...{ auth: 'none', baseUrl: MACHINE },
    },
  });
  expect(again.statusCode).toBe(409);
  expect((await me.read()).models[0]?.problem).toBeNull();
  await owner.send('POST', `/api/providers/${provider.id}/disable`);
  expect(await messageOf(me.trySing())).toEqual([409, expect.stringContaining('已经停用')]);
  expect((await me.read()).pieces).toEqual([]);
});

test('提交：同一个编号只算一次；价格变了、模型不对、没有这部作品的，都不提交', async () => {
  await addSinger();
  const requestId = crypto.randomUUID();
  const first = await me.trySing({ requestId, count: 2 });
  const second = await me.trySing({ requestId, count: 2 });
  expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
  expect(second.json<MusicStudio>().pieces.map(({ number }) => number)).toEqual([1, 2]);
  expect(await messageOf(me.trySing({ cents: 5 }))).toEqual([409, expect.stringContaining('价格')]);
  const wrong = { model: 'self-hosted-stable-audio' };
  expect((await me.trySing(wrong)).statusCode).toBe(400);
  expect((await me.trySing({ count: 7 })).statusCode).toBe(400);
  expect((await me.trySing({ lyrics: '[主歌]' })).json().message).toContain('还没有写歌词');
  const nowhere = musicClient(owner, crypto.randomUUID());
  expect((await nowhere.trySing()).statusCode).toBe(404);
  expect((await me.read()).pieces).toHaveLength(2);
});

test('选用：只认这部作品自己做好的；放进成片的删不掉，换掉之后能删，候选和文件都还在', async () => {
  await addSinger();
  await me.trySing();
  const [piece] = (await me.read()).pieces;
  const jobId = piece?.job.id ?? '';
  const choose = (where = me.url) => owner.send('POST', `${where}/choices`, { body: { jobId } });
  expect((await choose()).statusCode).toBe(404);
  await receiveSong(studio, jobId);
  const other = await settingsClient(owner).newWork();
  expect((await choose(`/api/works/${other.id}/music`)).statusCode).toBe(404);
  const [one, two] = await Promise.all([choose(), choose()]);
  expect([one.statusCode, two.statusCode].toSorted()).toEqual([200, 201]);
  const { id, mediaId } = one.json();

  const { shot } = await settingsClient(owner).newReadyShot({});
  expect(shot.id).toBeTruthy();
  const episode = (
    await owner.send('POST', `/api/works/${work.id}/episodes`, {
      body: { requestId: crypto.randomUUID(), title: '重逢' },
    })
  ).json();
  const settings = { musicId: id, fromMs: 0, volume: 40, ducks: true, fadesOut: true };
  const put = (version: number, music: object | null) =>
    owner.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
      body: { version, saveId: crypto.randomUUID(), music },
    });
  expect((await put(1, settings)).statusCode).toBe(200);
  expect((await me.read()).musics[0]?.usedBy).toEqual([
    { id: episode.id, number: 1, title: '重逢' },
  ]);
  const remove = () => owner.send('DELETE', `/api/musics/${id}`);
  expect((await remove()).json().error).toBe('in_use');
  await put(2, null);
  expect((await remove()).statusCode).toBe(204);
  const after = await me.read();
  expect([after.musics, after.pieces[0]?.musicId]).toEqual([[], null]);
  expect(after.pieces[0]?.timing).not.toBeNull();
  expect(existsSync(studio.media.localPath(mediaId))).toBe(true);
  const tomorrow = new Date(Date.now() + 48 * 3600_000);
  await cleanMedia(studio.db, studio.media, { remove: true, now: tomorrow });
  expect(existsSync(studio.media.localPath(mediaId))).toBe(true);
  expect((await choose()).json().mediaId).toBe(mediaId);
});

test('对歌词：配乐不用对，太长的不收，写错了说得出；在对的途中那一段删掉也不出错', async () => {
  await addSinger();
  const music = await me.upload(await makeRecording({ seconds: 2 }));
  const try_ = async (changes?: object) => {
    const response = await me.tryParts(music, changes);
    return [response.statusCode, response.json().message ?? ''];
  };
  expect(await try_()).toEqual([409, expect.stringContaining('先写上歌词')]);
  expect(await try_({ lyrics: '[主哥]\n晚' })).toEqual([400, expect.stringContaining('主哥')]);
  const long = await me.upload(await makeRecording({ format: 'mp3', seconds: 430 }));
  const refused = await me.tryParts(long, { lyrics: LYRICS });
  expect(refused.json().message).toContain('最多 7 分钟');
  expect((await try_({ lyrics: LYRICS }))[0]).toBe(201);
  const own = (await me.read()).musics.find(({ id }) => id === music.id);
  expect(own?.partsJob).toMatchObject({ status: 'queued', free: true });
  expect((await owner.send('DELETE', `/api/musics/${music.id}`)).statusCode).toBe(204);
  const jobs = await studio.db.selectFrom('jobs').select(['kind', 'music_id']).execute();
  expect(jobs).toEqual([{ kind: 'song_parts', music_id: null }]);
});

test('归档的作品：不能出、不能选用、不能对；取回来就能', async () => {
  await addSinger();
  await me.trySing();
  const [piece] = (await me.read()).pieces;
  await receiveSong(studio, piece?.job.id ?? '');
  const music = await me.upload(await makeRecording({ seconds: 2 }));
  const attempts = () => [
    () => me.trySing(),
    () => owner.send('POST', `${me.url}/choices`, { body: { jobId: piece?.job.id } }),
    () => me.tryParts(music, { lyrics: LYRICS }),
  ];
  await owner.send('POST', '/api/works/archive', { body: { workIds: [work.id] } });
  for (const attempt of attempts()) {
    const response = await attempt();
    expect([response.statusCode, response.json().error]).toEqual([409, 'work_archived']);
  }
  // 只看还是可以的。
  expect((await me.read()).pieces).toHaveLength(1);
  await owner.send('POST', '/api/works/restore', { body: { workIds: [work.id] } });
  for (const attempt of attempts()) expect((await attempt()).statusCode).toBe(201);
});

test('删除整部作品：歌、每句的时间和选用的都一起删掉', async () => {
  const provider: Provider = await addSinger();
  await me.trySing();
  const [piece] = (await me.read()).pieces;
  await receiveSong(studio, piece?.job.id ?? '');
  await me.choose(piece);
  await owner.send('POST', '/api/works/archive', { body: { workIds: [work.id] } });
  const gone = await owner.send('POST', `/api/works/${work.id}/deletion`, {
    body: { name: work.name },
  });
  expect([gone.statusCode, gone.body]).toEqual([expect.toBeOneOf([200, 204]), expect.anything()]);
  for (const table of ['jobs', 'musics', 'song_details', 'media_files']) {
    const { rows } = await studio.pool.query(`select 1 from ${table} where work_id = $1`, [
      work.id,
    ]);
    expect([table, rows.length]).toEqual([table, 0]);
  }
  // 用过的机器删得掉，因为记录都没有了。
  const removed = await owner.send('DELETE', `/api/providers/${provider.id}`);
  expect(removed.statusCode).toBe(204);
});

test('恢复备份：排着的歌标为没有成功，不收钱，单独数，不算进拆剧本里', async () => {
  await addSinger();
  await me.trySing({ count: 2 });
  const settled = await transitions.settleRestored(studio.db, '今天 10:00');
  expect(settled).toMatchObject({ music: 2, failed: 0, unknown: 0, onOwnMachine: 0 });
  const { pieces } = await me.read();
  expect(pieces.map(({ job }) => [job.status, job.costState, job.costCents])).toEqual([
    ['failed', 'released', 0],
    ['failed', 'released', 0],
  ]);
  expect(pieces[0]?.job.problem).toContain('请再出一次');
});
