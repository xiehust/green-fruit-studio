import {
  type EpisodeTimeline,
  englishSourceOf,
  type FinalView,
  gapsOf,
  type Shot,
  type TimelinePicture,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { join, speak, toWav } from '../../../test/support/voice.ts';
import { change } from '../../api/test/support.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

const { context, start, wait } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: 'self-hosted-fasth3',
});

/** 照现在的中文写好英文。 */
async function writeEnglish(
  shot: Shot,
  text = '阿栀 slams the door and runs.',
  sound = 'a door slamming, fast footsteps',
) {
  const latest = await context.me.readShot(shot.id);
  const source = englishSourceOf(latest, {
    ...{ time: latest.scene.time, blocking: latest.segment.blocking },
  });
  return context.me.saveShot(latest, {
    english: { text, sound, source },
  });
}
/** 拍一条，等后台听完里面的声音。 */
async function film(shot: Shot, count = 1) {
  const job = await wait(await context.me.submitVideo(shot), 'succeeded');
  const listened = () => context.studio.db.selectFrom('heard_voices').select('talk_ms').execute();
  await expect.poll(async () => (await listened()).length, { timeout: 20_000 }).toBe(count);
  return job;
}
const readTimeline = async ({ episode }: Shot) =>
  (await context.me.send('GET', `/api/episodes/${episode.id}/timeline`)).json<EpisodeTimeline>();
async function pictureOf(shot: Shot) {
  const [first] = (await readTimeline(shot)).shots;
  return first?.picture as Extract<TimelinePicture, { kind: 'video' }>;
}
const lastRequest = () => [...context.omni.jobs.values()].at(-1)?.request;

test('没有台词、写了英文：不锁静音，提示词里没有中文；做好之后成片里放它自己的声音', async () => {
  const shot = await writeEnglish(context.shot);
  expect((await context.me.preview(shot)).notes.join()).toContain('拍出动作声和环境声');
  await start();
  await film(shot);
  const request = lastRequest();
  expect(request?.sourceAudio).toBeNull();
  expect(request?.extra).not.toHaveProperty('audio_mode');
  expect(request?.prompt).not.toMatch(/\p{Script=Han}/u);
  expect(request?.prompt).toContain('<Subject 1> slams the door and runs.');
  const picture = await pictureOf(shot);
  expect(picture).toMatchObject({ ambience: 'clear', soundLevel: 0.6 });
  expect(picture.soundId).toBe(picture.ownSoundId);
  expect((await context.me.shotJobs(shot.id)).candidates[0]?.soundNotes).toEqual([]);

  // 中文改了：英文对不上，候选过期，再拍就照旧锁静音，不拿旧的去拍。
  await context.me.saveShot(await context.me.readShot(shot.id), { action: '阿栀慢慢坐下' });
  const { notes } = await context.me.preview(shot);
  expect(notes.join()).toContain('动作改过，英文的拍摄说明对不上了');
  expect((await context.me.shotJobs(shot.id)).candidates[0]).toMatchObject({
    expired: true,
    changes: [{ what: '动作改了' }],
  });
  await film(await context.me.readShot(shot.id), 2);
  expect(lastRequest()?.extra.audio_mode).toBe('lock_source');
  expect(lastRequest()?.prompt).not.toContain('slams the door');
  expect(await pictureOf(shot)).toMatchObject({ ambience: 'silent', soundId: null });

  // 重新写过英文，说得出改了什么。
  await writeEnglish(shot, '阿栀 sits down slowly.');
  expect((await context.me.shotJobs(shot.id)).candidates[0]?.changes).toMatchObject([
    { what: '加上了英文的拍摄说明' },
  ]);
});

test('拍的是怒吼：照样放，不提醒；写明要吼叫的，认错一小段也照样放', async () => {
  const seconds = 5;
  const roars = Float32Array.from({ length: seconds * 16_000 }, (_, at) => {
    const time = (at / 16_000) % 1.6;
    const phase = 2 * Math.PI * (170 * time + 30 * time * time);
    const tone = [1, 2, 3, 4, 5].reduce((sum, n) => sum + Math.sin(n * phase) / n, 0);
    return time < 1.3 ? 0.2 * tone * Math.sin((Math.PI * time) / 1.3) : 0;
  });
  context.omni.state.replaceSound = toWav(roars);
  const shot = await writeEnglish(context.shot, '阿栀 roars.', 'a furious roar, wind');
  await start();
  const job = await film(shot);
  expect(await pictureOf(shot)).toMatchObject({ ambience: 'clear', soundLevel: 0.6 });
  const { db } = context.studio;
  await db.updateTable('heard_voices').set({ talk_ms: 700 }).where('job_id', '=', job.id).execute();
  expect(await pictureOf(shot)).toMatchObject({ ambience: 'clear' });
  const { candidates } = await context.me.shotJobs(shot.id);
  expect(candidates[0]?.soundNotes).toEqual([]);
  await db.updateTable('heard_voices').set({ talk_ms: 1200 }).execute();
  expect(await pictureOf(shot)).toMatchObject({ ambience: 'talking', soundId: null });
});

test('里面还是有人说话：候选上写明，成片里不放，导出之前提醒；主人听过可以打开', async () => {
  context.omni.state.replaceSound = toWav(join(0.5, speak(4, { seconds: 3 }), 2));
  const shot = await writeEnglish(context.shot);
  await start();
  const job = await film(shot);
  expect((await context.me.shotJobs(shot.id)).candidates[0]?.soundNotes.join()).toContain(
    '像是有人在说话',
  );
  expect(await pictureOf(shot)).toMatchObject({ ambience: 'talking', soundId: null });
  const url = `/api/episodes/${shot.episode.id}`;
  const readFinal = async () => (await context.me.send('GET', `${url}/final`)).json<FinalView>();
  const { cut, timeline } = await readFinal();
  expect(gapsOf(timeline.shots, cut).map(({ text }) => text)).toContain(
    '1 个没有台词的镜头，视频里像是有人在说话，没有放它的声音',
  );
  // agent 读的时候和导出之前都知道是哪几个，怎样放出来。
  const agent = await connectAgent(context.studio);
  const muted = `没有放它的声音（镜头 ${shot.number}）`;
  const input = { episodeId: shot.episode.id };
  const seen = await agent.use('read_final', input);
  expect(seen.text).toContain(muted);
  expect(seen.text).toContain('ownSound');
  const { fingerprint } = seen.data;
  const early = { ...input, fingerprint, owner_words: '可以导出' };
  expect((await agent.tryUse('export_final', early)).text).toContain(muted);

  const own = { shotId: shot.id, jobId: job.id, headMs: 0, tailMs: 0, ownSound: true };
  const body = change(cut.version, { shots: [own] });
  expect((await context.me.send('PATCH', `${url}/final-cut`, { body })).statusCode).toBe(200);
  const picture = await pictureOf(shot);
  expect(picture.soundId).toBe(picture.ownSoundId);
  const after = await readFinal();
  expect(
    gapsOf(after.timeline.shots, after.cut)
      .map(({ text }) => text)
      .join(),
  ).not.toContain('没有台词');

  // 都不放时，写明没有声音的是哪几个。
  const mute = change(after.cut.version, { ownSoundVolume: 0 });
  expect((await context.me.send('PATCH', `${url}/final-cut`, { body: mute })).statusCode).toBe(200);
  const { text } = await agent.use('read_final', input);
  expect(text).toContain(`没有台词的镜头没有声音（镜头 ${shot.number}）`);
  await agent.leave();
});
