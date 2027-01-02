import { rm } from 'node:fs/promises';
import {
  applyVoices,
  type EpisodeTimeline,
  type FinalView,
  gapsOf,
  type Shot,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { makeVideo } from '../../../test/support/videos.ts';
import { join, speak, toWav, worsen } from '../../../test/support/voice.ts';
import { cleanMedia } from '../../api/src/clean-media.ts';
import { expectRecordsHaveFiles } from '../../api/test/support.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

const { context, start, stop, choose, wait } = selfHostedForEachTest();

/** 建一个有台词的镜头，每句上传一段合成的录音，提交视频。 */
async function film(...voices: Float32Array[]) {
  const { me } = context;
  const texts = voices.map((_, index) => `第 ${index + 1} 句。`);
  const { episode, shot } = await me.newReadyShot({ texts });
  await record(shot, voices);
  await choose(shot);
  return { episode, shot, job: await me.submitVideo(await me.readShot(shot.id)) };
}
async function record(shot: Shot, voices: readonly Float32Array[]) {
  for (const [index, voice] of voices.entries()) {
    const line = (await context.me.shotJobs(shot.id)).lines[index];
    if (!line) throw new Error('没有这句台词');
    const query = new URLSearchParams({
      requestId: crypto.randomUUID(),
      fingerprint: line.fingerprint,
    });
    const url = `/api/lines/${line.lineId}/recordings?${query}`;
    const headers = { 'content-type': 'application/octet-stream' };
    const response = await context.me.send('POST', url, { body: toWav(voice), headers });
    expect(response.statusCode, response.body).toBe(204);
  }
}
const heard = () => context.studio.db.selectFrom('heard_voices').selectAll().execute();
const compared = (count = 1) =>
  expect.poll(async () => (await heard()).length, { timeout: 20_000 }).toBe(count);
async function firstShot(episode: { id: string }) {
  const url = `/api/episodes/${episode.id}/timeline`;
  const timeline: EpisodeTimeline = (await context.me.send('GET', url)).json();
  const [shot] = timeline.shots;
  if (!shot) throw new Error('没有镜头');
  return shot;
}
const near = (ms: number) => expect.toSatisfy((value: number) => Math.abs(value - ms) <= 60);

test('视频里的录音推迟了、停顿变短了：台词用实际的时间，放视频自己的声音', async () => {
  context.omni.state.delayMs = 750;
  await start();
  const voices = [speak(1, { seconds: 1 }), join(speak(2, { seconds: 0.8 }))];
  const { episode, job } = await film(...voices);
  await wait(job, 'succeeded');
  await compared();
  const shot = await firstShot(episode);
  const [row] = await heard();
  expect(row).toMatchObject({ job_id: job.id, problem: '', sound_id: expect.any(String) });
  expect(shot).toMatchObject({
    voice: 'video',
    picture: { kind: 'video', soundId: row?.sound_id },
    // 我们排的是 0.3 秒和 1.6 秒。
    lines: [{ startMs: near(1050) }, { startMs: near(2350) }],
  });
  // 网页拿得到这个声音，清理时也不会删掉它。
  const sound = await context.me.send('GET', `/api/media/${row?.sound_id}`);
  expect([sound.statusCode, sound.headers['content-type']]).toEqual([200, 'audio/wav']);
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await cleanMedia(context.studio.db, context.studio.media, { remove: true, now: later });
  expect((await firstShot(episode)).picture).toMatchObject({ soundId: row?.sound_id });
  await expectRecordsHaveFiles(context.studio);

  // 之后换了一段录音：视频里的就不是它了，改用我们自己的，按平常的时间排。
  await record(await context.me.readShot(shot.shotId), [speak(9, { seconds: 1 })]);
  const { id, lines } = await context.me.readShot(shot.shotId);
  const [take] = (await context.me.shotJobs(id)).lines[0]?.takes ?? [];
  const body = { jobId: take?.jobId, replaces: null };
  const chosen = await context.me.send('POST', `/api/lines/${lines[0]?.id}/selection`, { body });
  expect(chosen.statusCode, chosen.body).toBeLessThan(300);
  expect(await firstShot(episode)).toMatchObject({
    voice: 'changed',
    picture: { soundId: null },
    lines: [{ startMs: 300 }, {}],
  });
});

test('模型照着录音重新说了一遍，快慢不一样：认得出来，放视频自己的声音，台词照实际开口的时间', async () => {
  const { omni } = context;
  const second = speak(2, { seconds: 1, pitch: 0.97, pace: 1.02 });
  const thud = worsen(new Float32Array(5600), { noise: 0.3 });
  omni.state.replaceSound = toWav(
    // 说完之后另外响了一小截，不算台词，但要写明有别的声音。
    join(
      0.32,
      speak(1, { seconds: 1.5, pace: 1.15, pause: 1.4, pitch: 1.04 }),
      1,
      second,
      0.25,
      thud,
      1,
    ),
  );
  await start();
  const { episode, job } = await film(speak(1, { seconds: 1.5 }), speak(2, { seconds: 1 }));
  await wait(job, 'succeeded');
  await compared();
  const [row] = await heard();
  expect(row?.lines[0]?.alike).toBeLessThan(0.65);
  const starts =
    320 + (speak(1, { seconds: 1.5, pace: 1.15, pause: 1.4 }).length / 16_000 + 1) * 1000;
  expect(await firstShot(episode)).toMatchObject({
    ...{ voice: 'respoken', hasExtraSound: true },
    picture: { soundId: row?.sound_id },
    lines: [{ startMs: near(320) }, { startMs: near(starts) }],
  });
});

test('配音里加了一声笑，视频里没有：台词都在，照样是我们的录音', async () => {
  const talk = speak(1, { seconds: 2 });
  const laugh = speak(70, { seconds: 0.7, pitch: 1.9 });
  context.omni.state.replaceSound = toWav(join(0.8, talk, 2));
  const { episode, shot, job } = await film(join(talk, 0.15, laugh));
  // 上传的录音没有加的声音，改成生成的那种样子。比的时候只看这个。
  const text = shot.lines[0]?.text ?? '';
  const delivery = JSON.stringify({ sounds: [{ at: text.length, sound: 'laugh' }] });
  const { pool } = context.studio;
  await pool.query('alter table jobs disable trigger user');
  await pool.query(
    `update jobs set input = jsonb_set(input, '{delivery}', $1) where kind = 'speech'`,
    [delivery],
  );
  await pool.query('alter table jobs enable trigger user');
  await start();
  await wait(job, 'succeeded');
  await compared();
  expect(await firstShot(episode)).toMatchObject({
    voice: 'video',
    lines: [{ startMs: near(800) }],
  });
});

test('模型自己重新念了一遍：记下对不上，用我们自己的配音', async () => {
  const { omni } = context;
  omni.state.replaceSound = toWav(join(0.8, speak(5, { seconds: 1, pitch: 1.3 }), 3.2));
  await start();
  const { episode, job } = await film(speak(1, { seconds: 1 }));
  await wait(job, 'succeeded');
  await compared();
  const [row] = await heard();
  expect(row?.lines[0]?.alike).toBeLessThan(0.6);
  expect(await firstShot(episode)).toMatchObject({
    voice: 'unmatched',
    picture: { soundId: null },
    lines: [{ startMs: 300 }],
  });
});

test('推迟之后，话被视频的结尾切掉：不当成完整的，改放配音；选用之前就写明，不拦着选用', async () => {
  const { omni, me } = context;
  // 第 0.3 秒开口，说 4 秒，5 秒的镜头本来装得下。
  omni.state.delayMs = 1600;
  await start();
  const { episode, shot, job } = await film(speak(3, { seconds: 4 }));
  await wait(job, 'succeeded');
  await compared();
  expect(await firstShot(episode)).toMatchObject({
    voice: 'partial',
    picture: { soundId: null },
    lines: [{ startMs: 300 }],
  });
  const [candidate] = (await me.shotJobs(shot.id)).candidates;
  expect(candidate?.soundNotes).toEqual(['视频里这句话没有说完：“第 1 句。”']);
  const url = `/api/segments/${shot.segment.id}/selection`;
  const body = { jobId: job.id, replaces: null };
  expect((await me.send('POST', url, { body })).statusCode).toBeLessThan(300);
});

test('以前的视频也补上；算法改了会重新比；文件找不到时记下原因，不会一直重复', async () => {
  await start();
  const { episode, job } = await film(speak(1, { seconds: 1 }));
  const done = await wait(job, 'succeeded');
  await compared();
  await stop();
  const { db, media } = context.studio;
  const [first] = await heard();
  await db.deleteFrom('heard_voices').execute();
  expect(await firstShot(episode)).toMatchObject({ voice: 'checking', lines: [{ startMs: 300 }] });
  await start();
  await compared();
  // 声音已经取出来过，不会再存一份。
  expect((await heard())[0]).toMatchObject({ sound_id: first?.sound_id, lines: first?.lines });
  expect((await firstShot(episode)).voice).toBe('video');
  await stop();

  await rm(media.localPath(done.result?.mediaId ?? ''));
  await db.deleteFrom('heard_voices').execute();
  await start();
  await compared();
  expect((await heard())[0]).toMatchObject({ sound_id: null, lines: [{ alike: 0 }] });
  expect((await heard())[0]?.problem).not.toBe('');
  expect((await firstShot(episode)).voice).toBe('unknown');
});

test('导入的视频，声音轨是静音的：不能说成放着它自己的声音，照旧提醒台词没有配音；有声音的照放', async () => {
  const { me } = context;
  await start();
  const bring = async (sound: string[]) => {
    const { episode, shot } = await me.newReadyShot({ texts: ['你来了。'] });
    const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '海边.mp4' });
    const made = await me.send('POST', `/api/shots/${shot.id}/videos?${query}`, {
      body: await makeVideo({ size: '360x640', seconds: 3, sound }),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(made.statusCode, made.body).toBe(201);
    return episode;
  };
  const silent = await bring(['-af', 'volume=0', '-c:a', 'aac']);
  const loud = await bring(['-c:a', 'aac']);
  await compared(2);
  const read = async ({ id }: { id: string }) => {
    const { cut, timeline } = (await me.send('GET', `/api/episodes/${id}/final`)).json<FinalView>();
    const { shots } = applyVoices(timeline, cut);
    return [
      shots[0]?.voice,
      gapsOf(shots, cut)
        .map(({ text }) => text)
        .join('；'),
    ];
  };
  expect(await read(silent)).toEqual([
    'unmatched',
    expect.stringContaining('1 个镜头有台词还没有配音，没有声音'),
  ]);
  expect(await read(loud)).toEqual(['chosen', expect.not.stringContaining('还没有配音')]);
});
