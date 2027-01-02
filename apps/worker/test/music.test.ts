import { writeFile } from 'node:fs/promises';
import { transitions } from '@green-fruit/jobs';
import { findDoubts, type Music, type MusicStudio, toModelLyrics } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addMusicMachine, LYRICS, musicClient } from '../../../test/support/music-client.ts';
import {
  listeningOf,
  type MusicMachine,
  packZip,
  startMusicMachine,
} from '../../../test/support/music-machine.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { costOf } from './support.ts';

/** 出歌、出配乐、对歌词：真实的接口服务、数据库、文件和后台进程，只有两台机器是假的。 */
vi.setConfig({ testTimeout: 60_000 });
const FREE = { costCents: 0, costState: 'settled' };
const RELEASED = { costCents: 0, costState: 'released' };
let singer: MusicMachine;
let composer: MusicMachine;
let studio: Studio;
let me: ReturnType<typeof musicClient>;
let worker: Worker | null = null;
let output = '';

beforeEach(async () => {
  [singer, composer] = await Promise.all([
    startMusicMachine('yue2'),
    startMusicMachine('stable-audio'),
  ]);
  output = '';
  studio = await startStudio();
  const owner = await studio.signedIn('owner', 'admin');
  await addMusicMachine(owner, 'self_hosted_yue2', singer.url);
  await addMusicMachine(owner, 'self_hosted_stable_audio', `${composer.url}/v1/music`);
  const work = await settingsClient(owner).newWork();
  me = musicClient(owner, work.id);
});
afterEach(async () => {
  await stop();
  // 机器的原话不显示，也不写进日志。
  expect(output).not.toMatch(/secret-in/);
  const { rows } = await studio.pool.query('select row_to_json(t)::text as line from jobs t');
  expect(rows.map(({ line }) => line).join('')).not.toMatch(/secret-in/);
  await studio.stop();
  await Promise.all([singer.stop(), composer.stop()]);
});
const start = async (giveUpMs = 60_000) => {
  worker = await startWorker(studio, { env: { SELF_HOSTED_GIVE_UP_MS: String(giveUpMs) } });
};
async function stop(how: 'stop' | 'kill' = 'stop') {
  await worker?.[how]();
  output += worker?.output() ?? '';
  worker = null;
}
const only = ({ pieces }: MusicStudio) => {
  const [piece] = pieces;
  if (!piece) throw new Error('没有候选');
  return piece;
};
const sing = async (changes: object = {}) => {
  const response = await me.trySing(changes);
  expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
};

test('出两首歌：不用预算，各用各的种子；存成和上传的一样的 WAV，每句都有时间，可疑的字标出来', async () => {
  await sing({ count: 2, lyrics: `${LYRICS}\n生僻的字\n唱得含糊` });
  await start();
  const { pieces } = await me.settled();
  expect(pieces.map(({ number, name }) => [number, name])).toEqual([
    [1, '信纸'],
    [2, '信纸'],
  ]);
  expect(pieces.map(({ job }) => costOf(job))).toEqual([FREE, FREE]);
  const [first, second] = singer.asked;
  expect(first?.body).toMatchObject({
    lyrics: '[Verse]\n晚风绕过窗台\n把信纸吹开\n\n[Chorus]\n等你靠岸\n生僻的字\n唱得含糊\n',
    style: 'Mandarin, piano ballad, 72 BPM',
    listen: true,
    fit: { tries: 6, intro: 12, ending: 6, seconds: [0, 360] },
  });
  expect(first?.body.seed).not.toBe(second?.body.seed);
  const [piece] = pieces;
  expect(piece?.job.result).toMatchObject({ contentType: 'audio/wav', durationMs: 6000 });
  const { timing } = piece ?? {};
  expect(timing).toMatchObject({ durationMs: 6000, bpm: 120 });
  expect(timing?.lines[0]).toMatchObject({ section: 'Verse', text: '晚风绕过窗台', startMs: 600 });
  expect(timing && findDoubts(timing).map(({ note }) => note)).toEqual([
    ...['', '', ''],
    '“生僻”听成“升起”',
    '唱得含糊',
  ]);
  await expectRecordsHaveFiles(studio);
});

test('配乐：写几秒就做几秒，写明不要人声', async () => {
  expect((await me.tryCompose()).statusCode).toBe(201);
  await start();
  const piece = only(await me.settled());
  expect(composer.asked[0]?.body).toMatchObject({
    prompt: 'TrackType: Music, VocalType: Instrumental, tense low strings',
    seconds: 5,
  });
  expect(piece.job.result?.durationMs).toBe(5000);
  expect([piece.timing, piece.timingProblem, piece.lyrics]).toEqual([null, '', null]);
});

test('选用：在音乐里加一段，用同一个文件；再选一次还是它；删掉之后候选还在，还能再选', async () => {
  await sing();
  await start();
  const before = only(await me.settled());
  const music = await me.choose(before, '主题曲');
  expect(await me.choose(before)).toEqual(music);
  const { musics, pieces } = await me.read();
  expect(music.mediaId).toBe(before.job.result?.mediaId);
  expect(pieces[0]?.musicId).toBe(music.id);
  expect(musics).toEqual([
    expect.objectContaining({
      ...{ id: music.id, name: '主题曲', jobId: before.job.id, lyrics: LYRICS, parts: null },
      timing: before.timing,
    }),
  ]);
  // 网页按位置读，文件头要正好 44 字节。
  const { rows } = await studio.pool.query('select byte_size from media_files where id = $1', [
    music.mediaId,
  ]);
  expect(Number(rows[0].byte_size)).toBe(44 + 6 * 48_000 * 4);
  await studio.pool.query('delete from musics where id = $1', [music.id]);
  expect(only(await me.read()).musicId).toBeNull();
  expect((await me.choose(before)).mediaId).toBe(music.mediaId);
  await expectRecordsHaveFiles(studio);
});

test('给上传的歌对歌词、分人声：把歌压小了送过去，两条都存好；再对一次换成新的', async () => {
  const music: Music = await me.upload(await makeRecording({ format: 'mp3', seconds: 6 }));
  expect((await me.tryParts(music)).json().message).toContain('先写上歌词');
  const response = await me.tryParts(music, { lyrics: LYRICS });
  expect(response.statusCode).toBe(201);
  // 正在对的时候不能再点一次。
  expect((await me.tryParts(music, { lyrics: LYRICS })).json().message).toContain('正在对');
  await start();
  const { musics } = await me.settled();
  const [own] = musics;
  expect(own).toMatchObject({ lyrics: LYRICS, partsJob: null, usedBy: [] });
  expect(own?.timing?.lines.map(({ text }) => text)).toEqual([
    ...['晚风绕过窗台', '把信纸吹开', '等你靠岸'],
  ]);
  expect(own?.parts?.vocalsId).not.toBe(own?.parts?.accompanimentId);
  const audio = Buffer.from(String(singer.asked[0]?.body.audio), 'base64');
  expect(audio.subarray(0, 4).toString()).toBe('fLaC');
  // 第二次没有对成：以前对好的时间还留着，写明原因。
  singer.state.listening = '{"lines": 1}';
  expect((await me.tryParts(music)).statusCode).toBe(201);
  const [again] = (await me.settled()).musics;
  expect(again?.timing).toEqual(own?.timing);
  expect(again?.parts?.vocalsId).not.toBe(own?.parts?.vocalsId);
  await expectRecordsHaveFiles(studio);
});

test('没有对成歌词，歌照样留下：机器对的时候出错、给的时间不对、旧的服务不会对', async () => {
  await start();
  await sing({ lyrics: '[主歌]\n这一首对不成' });
  expect(only(await me.settled())).toMatchObject({
    timing: null,
    timingProblem: expect.stringContaining('出错了'),
  });
  for (const listening of [
    'not json',
    JSON.stringify({ lines: [] }),
    // 时间倒着走。
    JSON.stringify({
      ...{ bpm: null, beats: [3, 1], downbeats: [], differences: [], lines: [] },
    }),
  ]) {
    singer.state.listening = listening;
    await sing();
    expect(only(await me.settled())).toMatchObject({
      job: { status: 'succeeded' },
      timing: null,
      timingProblem: '机器给的歌词时间不对，没有用',
    });
  }
  singer.state.listening = null;
  singer.state.isOld = true;
  await sing();
  const old = only(await me.settled());
  expect(old.timingProblem).toContain('prepare.sh');
  expect(Object.keys(singer.asked.at(-1)?.body ?? {}).toSorted()).toEqual([
    ...['lyrics', 'seed', 'style'],
  ]);
  // 旧的服务也分不了人声，写明怎么办。
  const music = await me.choose(old);
  expect((await me.tryParts(music)).statusCode).toBe(201);
  const [own] = (await me.settled()).musics;
  expect(own?.partsJob).toMatchObject({
    status: 'failed',
    problem: expect.stringContaining('prepare.sh'),
  });
});

test('机器没开：写清楚，先排着，开好就自动做；一直没开，到时间自己停下', async () => {
  await singer.turnOff();
  await sing();
  await start();
  await expect
    .poll(async () => only(await me.read()).job, { timeout: 20_000 })
    .toMatchObject({
      ...{ status: 'queued', stall: 'off', canCancel: true },
      problem: expect.stringContaining('“我的唱歌机器”没有开，或者隧道断了'),
    });
  await singer.reconnect();
  expect(only(await me.settled()).job).toMatchObject({ status: 'succeeded', stall: null });
  expect(singer.asked).toHaveLength(1);
  await stop();
  composer.state.isGone = true;
  await me.tryCompose();
  await start(1500);
  const { job } = only(await me.settled());
  expect(job.problem).toContain('没有交上去。开好之后请再来一次');
  expect(costOf(job)).toEqual(RELEASED);
});

test('做的时候断开、出错、填反了地址：都算没有做成，不标成状态不明，不自动再交', async () => {
  await start();
  const cases = [
    [
      () =>
        singer.next((response) => {
          response.destroy();
          return null;
        }),
      '没有另外花钱，请再出一次',
    ],
    [
      () => singer.next(() => ({ status: 500, body: { error: 'secret-in-message' } })),
      '服务器出错',
    ],
    [() => singer.next(() => ({ status: 200, body: {} })), '没有给声音'],
    [
      () => {
        singer.state.model = 'medium';
      },
      '这个地址上是 Stable Audio 3，不是 YuE2',
    ],
  ] as const;
  for (const [prepare, reason] of cases) {
    prepare();
    await sing();
    const { job } = only(await me.settled());
    expect([job.status, job.problem]).toEqual(['failed', expect.stringContaining(reason)]);
    expect(costOf(job)).toEqual(RELEASED);
  }
  expect(singer.asked).toHaveLength(3);
});

test('几首一起要：一次只交一首，别的写着排队；排着的能取消', async () => {
  singer.state.runMs = 1500;
  await sing({ count: 3 });
  await start();
  await expect
    .poll(async () => (await me.read()).pieces.map(({ job }) => job.status), { interval: 100 })
    .toEqual(expect.arrayContaining(['submitting', 'queued', 'queued']));
  const waiting = (await me.read()).pieces.filter(({ job }) => job.status === 'queued').at(-1);
  const { pieces } = await me.cancel(waiting?.job.id);
  expect(pieces.find(({ job }) => job.id === waiting?.job.id)?.job.status).toBe('cancelled');
  await me.settled();
  expect(singer.asked).toHaveLength(2);
});

test('做的途中后台被强行结束：不标成状态不明，写明再出一次；收到之后才断的，重启之后接着存好', async () => {
  singer.state.runMs = 20_000;
  await sing();
  await start();
  await expect.poll(() => singer.asked.length, { timeout: 15_000 }).toBe(1);
  await stop('kill');
  await start();
  expect(only(await me.settled()).job).toMatchObject({
    status: 'failed',
    problem: expect.stringContaining('请再出一次'),
  });
  await stop();
  // 收到的整份已经在数据库里，还没有拆开。
  await sing();
  const id = only(await me.read()).job.id;
  const listening = JSON.stringify(listeningOf(toModelLyrics(LYRICS), 6));
  const pack = packZip({ 'song.flac': singer.state.song, 'listening.json': listening });
  await transitions.startSubmitting(studio.db, id);
  await transitions.receiveResult(studio.db, id, pack, 0);
  await start();
  const saved = only(await me.settled());
  expect([saved.job.status, saved.timing?.lines.length]).toEqual(['succeeded', 3]);
  await expectRecordsHaveFiles(studio);
});

test('机器交回来的一份坏了：不丢，写明原因，等人处理；不会当成做好了', async () => {
  await sing();
  const { id } = only(await me.read()).job;
  await transitions.startSubmitting(studio.db, id);
  await transitions.receiveResult(studio.db, id, Buffer.from('not a zip'), 0);
  await start();
  await expect
    .poll(async () => only(await me.read()).job, { timeout: 30_000 })
    .toMatchObject({ status: 'download_failed', problem: expect.stringContaining('zip') });
  await expectRecordsHaveFiles(studio);
});

test('正好在交的时候点了取消：先记下，没有交成就取消，不再试', async () => {
  await singer.turnOff();
  await sing();
  const { id } = only(await me.read()).job;
  // 像后台正在试一样。
  await transitions.startSubmitting(studio.db, id);
  const asked = only(await me.cancel(id)).job;
  expect([asked.status, asked.cancelRequested]).toEqual(['submitting', true]);
  const sent = { id, status: 'submitting' as const, provider_job_id: null };
  await transitions.returnToQueue(studio.db, sent, '没有开', 0);
  await transitions.cancelUnsent(studio.db, id);
  expect(only(await me.read()).job.status).toBe('cancelled');
});

test('可能没有唱完的写明；之后再对一次歌词，这句话还在', async () => {
  await sing({ lyrics: `${LYRICS}\n这一首没唱完` });
  await start();
  const piece = only(await me.settled());
  expect(piece).toMatchObject({ notes: expect.stringContaining('没有唱完'), timingProblem: '' });
  expect((await me.tryParts(await me.choose(piece))).statusCode).toBe(201);
  const after = await me.settled();
  expect(after.musics[0]?.parts).not.toBeNull();
  expect(only(after).notes).toBe(piece.notes);
});

test('对歌词还排着，把那首歌删掉：轮到时写明删掉了，不交给机器，也不露出文件在哪里', async () => {
  const music = await me.upload(await makeRecording({ format: 'mp3', seconds: 6 }));
  expect((await me.tryParts(music, { lyrics: LYRICS })).statusCode).toBe(201);
  await me.remove(music.id);
  await start();
  const problemOf = async () => {
    const { rows } = await studio.pool.query(`select status, problem from jobs`);
    return rows[0];
  };
  await expect.poll(problemOf, { timeout: 20_000 }).toEqual({
    ...{ status: 'failed', problem: '那首歌已经删掉了，没有对' },
  });
  // 文件还在，但是打不开的，也不把程序的原话给人看。
  const broken = await me.upload(await makeRecording({ format: 'mp3', seconds: 6 }));
  await writeFile(studio.media.localPath(broken.mediaId), 'broken');
  await me.tryParts(broken, { lyrics: LYRICS });
  const [own] = (await me.settled()).musics;
  expect(own?.partsJob?.problem).toBe('要对歌词的那首歌打不开，没有交给机器。请重新上传再试');
  expect(singer.asked).toEqual([]);
});

test('机器正在唱，不想等了：马上取消，不花钱；机器上唱完的那一首不要', async () => {
  singer.state.runMs = 20_000;
  await sing();
  await start();
  await expect.poll(() => singer.asked.length, { timeout: 15_000 }).toBe(1);
  const { job } = only(await me.read());
  expect(job).toMatchObject({ status: 'submitting', canCancel: true });
  expect(only(await me.cancel(job.id)).job).toMatchObject({ cancelRequested: true });
  const after = only(await me.settled()).job;
  expect([after.status, costOf(after)]).toEqual(['cancelled', RELEASED]);
  expect(after.events.at(-1)?.message).toContain('不等机器做完了');
});
