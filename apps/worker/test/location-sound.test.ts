import { findVideoModel } from '@green-fruit/models';
import {
  type BatchProgress,
  type EpisodeTimeline,
  englishSourceOf,
  type FinalView,
  type Reference,
  type Shot,
  type SoundOptions,
  type SoundQuote,
  type TimelinePicture,
} from '@green-fruit/shared';
import { beforeEach, expect, test } from 'vitest';
import { readSamples } from '../../../packages/media/src/audio-video.ts';
import { connectAgent } from '../../../test/support/agent.ts';
import { chooseImages } from '../../../test/support/image-settings.ts';
import { FASTH3, FULL_H3 } from '../../../test/support/vllm-omni.ts';
import { join, speak, toWav } from '../../../test/support/voice.ts';
import { change } from '../../api/test/support.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

const { context, start, stop, choose, record, wait, act } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: 'self-hosted-h3',
});
beforeEach(async () => {
  context.omni.state.models = [FULL_H3];
  context.shot = (await context.me.newReadyShot({ texts: ['末班车，还有七分钟。'] })).shot;
  await choose(context.shot);
});
const SOUND = 'gravel crunching underfoot, cloth rustling';

async function writeEnglish(shot: Shot, sound = SOUND) {
  const latest = await context.me.readShot(shot.id);
  const source = englishSourceOf(latest, {
    ...{ time: latest.scene.time, blocking: latest.segment.blocking },
  });
  return context.me.saveShot(latest, {
    english: { text: '阿栀 turns around slowly.', sound, source },
  });
}
/** 上传录音，用原版 H3 拍一条。 */
async function film({ english = SOUND } = {}) {
  const { shot } = context;
  await record(shot, 1.5);
  if (english) await writeEnglish(shot, english);
  await start();
  return wait(await context.me.submitVideo(await context.me.readShot(shot.id)), 'succeeded');
}
const scopeOf = ({ segment }: Shot) => ({ kind: 'segments' as const, ids: [segment.id] });
const quote = async (options: Partial<SoundOptions> = {}) =>
  context.me.post<SoundQuote>('/api/sounds/quote', { scope: scopeOf(context.shot), ...options });
async function submit(options: Partial<SoundOptions> = {}) {
  const { fingerprint } = await quote(options);
  const body = { requestId: crypto.randomUUID(), fingerprint };
  return context.me.post<BatchProgress>('/api/sounds', {
    ...{ scope: scopeOf(context.shot), ...options, ...body },
  });
}
const stateOf = async (kind: 'field' | 'bed') =>
  (await quote()).items.find((item) => item.kind === kind)?.state;
const readFinal = async () =>
  (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/final`)
  ).json<FinalView>();
const readTimeline = async () =>
  (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/timeline`)
  ).json<EpisodeTimeline>();
const pictureOf = ({ shots }: EpisodeTimeline) =>
  shots[0]?.picture as Extract<TimelinePicture, { kind: 'video' }>;
const lastRequest = () => [...context.omni.jobs.values()].at(-1)?.request;
const locationUrl = async () => {
  const bed = (await quote()).items.find(({ kind }) => kind === 'bed');
  return `/api/locations/${bed?.id}`;
};
async function writeLocation(sound: string) {
  const url = await locationUrl();
  const { version } = (await context.me.send('GET', url)).json<Reference>();
  const response = await context.me.send('PATCH', url, { body: change(version, { sound }) });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Reference>();
}
/** 每 0.1 秒最响是多少。 */
async function levelsOf(mediaId: string) {
  const { studio } = context;
  const samples = await readSamples(studio.media.localPath(mediaId), 8000);
  return Array.from({ length: Math.floor(samples.length / 800) }, (_, at) =>
    samples.slice(at * 800, (at + 1) * 800).reduce((most, one) => Math.max(most, Math.abs(one)), 0),
  );
}

test('给有台词的视频补现场声：画面和人声不动，只留下补出来的；成片里叠在配音下面，换了候选就不用', async () => {
  const video = await film();
  const [item] = (await quote()).items;
  expect(item).toMatchObject({ kind: 'field', state: 'none', included: true, sounds: [SOUND] });
  const batch = await submit({ beds: false });
  expect(batch).toMatchObject({ jobs: 1, sound: 1, free: true, costCents: 0 });
  // 正在做的时候不能再交一条。
  expect(await quote({ remake: true })).toMatchObject({ fingerprint: null });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');

  const request = lastRequest();
  expect(request?.prompt).toContain(SOUND);
  expect(request?.prompt).toContain('No music');
  expect(request?.prompt).not.toMatch(/\p{Script=Han}/u);
  expect(request).toMatchObject({ steps: '30', flowShift: '12', sourceAudio: null });
  expect(request?.extra).toEqual({ task: 'ref2va', audio_flow_shift: 3 });
  expect(request?.redo).toMatchObject({ frames: 124, videoMask: 0 });
  // 录音是开头的一段，前后多留一点；后面都要重做。
  const mask = request?.audioMask as number[];
  expect(mask).toHaveLength(207);
  const kept = mask.filter((one) => one === 0).length / 40;
  expect(kept).toBeGreaterThan(1.4);
  expect(kept).toBeLessThan(2);
  expect(mask.at(-1)).toBe(1);

  const timeline = await readTimeline();
  const picture = pictureOf(timeline);
  expect(picture).toMatchObject({ jobId: video.id, fieldLevel: 0.9 });
  const levels = await levelsOf(picture.fieldId ?? '');
  const firstKept = mask.indexOf(0) / 40;
  // 人声那一段去掉了，别的地方有声音。
  expect(
    Math.max(...levels.slice(Math.ceil(firstKept * 10) + 1, Math.ceil(firstKept * 10) + 13)),
  ).toBe(0);
  expect(Math.max(...levels.slice(30, 45))).toBeGreaterThan(0.01);

  // 关掉、调成 0 都不放。
  const { cut } = await readFinal();
  const url = `/api/episodes/${context.shot.episode.id}/final-cut`;
  const own = { shotId: context.shot.id, jobId: video.id, headMs: 0, tailMs: 0, ownSound: null };
  const off = change(cut.version, {
    shots: [{ ...own, fieldSound: false, fieldId: picture.fieldId }],
  });
  expect((await context.me.send('PATCH', url, { body: off })).statusCode).toBe(200);
  expect(pictureOf(await readTimeline()).fieldId).toBeUndefined();
  const on = change(cut.version + 1, { shots: [], fieldSoundVolume: 50 });
  expect((await context.me.send('PATCH', url, { body: on })).statusCode).toBe(200);
  expect(pictureOf(await readTimeline())).toMatchObject({ fieldLevel: 0.5 });

  // 写的声音改了：照样用着，标出来，重做才换。
  await writeEnglish(context.shot, 'wind only');
  expect(await stateOf('field')).toBe('stale');
  // 声音只在补的时候用，视频没有过期。
  expect((await context.me.shotJobs(context.shot.id)).candidates[0]).toMatchObject({
    expired: false,
  });
  // 又拍了一条：那一条还没有补，不能拿旧的来用。
  await wait(await context.me.submitVideo(await context.me.readShot(context.shot.id)), 'succeeded');
  expect(await stateOf('field')).toBe('none');
  expect(pictureOf(await readTimeline()).fieldId).toBeUndefined();
});

test('做不了的都写明为什么：没有写英文的声音、写了中文；机器上是草稿的先等着，换成原版自动接着做', async () => {
  await film({ english: '' });
  expect((await quote()).items[0]).toMatchObject({
    ...{ state: 'blocked', included: false },
    problem: expect.stringContaining('没有用英文写要有什么声音'),
  });
  await writeEnglish(context.shot, '脚步声');
  expect((await quote()).items[0]?.problem).toContain('会被念出来');
  await writeEnglish(context.shot);
  expect((await quote()).items[1]).toMatchObject({
    ...{ kind: 'bed', state: 'blocked', problem: expect.stringContaining('听得到什么') },
  });

  context.omni.state.models = ['FastVideo/FastVideo-FastH3-Omni-8-Step-V1'];
  await submit();
  // 每次再试的那一下不算等着，所以两样从同一次读到的看。
  await expect
    .poll(async () => (await quote()).items[0], { timeout: 20_000 })
    .toMatchObject({ state: 'waiting', problem: expect.stringContaining('要用原版 H3') });
  context.omni.state.models = [FULL_H3];
  await expect.poll(() => stateOf('field'), { timeout: 40_000 }).toBe('done');
});

test('拍好的台词镜头只补写声音：不用写画面，视频不过期，马上能补', async () => {
  await film({ english: '' });
  const latest = await context.me.readShot(context.shot.id);
  const source = englishSourceOf(latest, {
    ...{ time: latest.scene.time, blocking: latest.segment.blocking },
  });
  await context.me.saveShot(latest, { english: { text: '', sound: SOUND, source } });
  expect((await context.me.shotJobs(latest.id)).candidates[0]).toMatchObject({
    ...{ expired: false, changes: [] },
  });
  await submit({ beds: false });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
});

test('状态不明的写成要处理，不说正在做；结束的那条又接着查，正好有另一条在做时说明原因', async () => {
  await film();
  context.omni.next('create', () => ({ status: 500, body: {} }));
  await submit({ beds: false });
  await expect.poll(() => stateOf('field'), { timeout: 20_000 }).toBe('attention');
  const [item] = (await quote({ remake: true })).items;
  expect(item).toMatchObject({ included: false, problem: expect.stringContaining('500') });
  expect(
    (await act({ id: item?.jobId ?? '' }, 'resolve', { action: 'not_submitted' })).statusCode,
  ).toBe(200);

  context.omni.state.runMs = null;
  await submit({ beds: false });
  const first = { id: (await quote()).items[0]?.jobId ?? '' };
  await wait(first, 'submitted');
  await context.omni.turnOff();
  await expect.poll(() => stateOf('field'), { timeout: 20_000 }).toBe('off');
  expect((await act(first, 'stop-waiting', { charged: false })).statusCode).toBe(200);
  await wait(first, 'failed');
  await context.omni.reconnect();
  await submit({ beds: false });
  const refused = await act(first, 'resume');
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('正在做另一条'),
  ]);
});

test('补出来的里面有人说话：不用，写明；主人听过留下的不再重做，重做出来的要另外听', async () => {
  await film();
  context.omni.state.replaceSound = toWav(join(2.2, speak(4, { seconds: 2.8 })));
  await submit({ beds: false });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('talking');
  expect(pictureOf(await readTimeline()).fieldId).toBeUndefined();
  // 主人听过，觉得没有，照样能放。
  const { cut, timeline } = await readFinal();
  const { jobId } = pictureOf(timeline);
  expect(pictureOf(timeline)).toMatchObject({ fieldTalks: true });
  const own = { shotId: context.shot.id, jobId, headMs: 0, tailMs: 0, ownSound: null };
  const { fieldId } = pictureOf(timeline);
  const body = change(cut.version, { shots: [{ ...own, fieldSound: true, fieldId }] });
  const url = `/api/episodes/${context.shot.episode.id}/final-cut`;
  expect((await context.me.send('PATCH', url, { body })).statusCode).toBe(200);
  expect(pictureOf(await readTimeline()).fieldId).toBe(fieldId);
  expect(await quote({ beds: false })).toMatchObject({
    ...{ fingerprint: null, items: [{ state: 'done', included: false, mediaId: fieldId }] },
  });
  // 重做的一条里又有人说话：他没有听过，不放进成片，用的还是他留下的那条。
  await submit({ beds: false, remake: true });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('fallback');
  expect((await quote()).items[0]?.problem).toContain('有人在说话');
  expect(pictureOf(await readTimeline()).fieldId).toBe(fieldId);
  context.omni.state.replaceSound = null;
  await submit({ beds: false, remake: true });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
  const now = pictureOf((await readFinal()).timeline);
  expect(now.fieldId).not.toBe(fieldId);
  expect(now.fieldTalks).toBeUndefined();
});

test('地点的环境声：拍没有人的空镜头，统一响度，铺满这个地点；改了写的声音标出来', async () => {
  await film();
  const location = await writeLocation('strong cold wind, dry grass hissing');
  await submit({ fields: false });
  await expect.poll(() => stateOf('bed'), { timeout: 30_000 }).toBe('done');
  const request = lastRequest();
  expect(request?.prompt).toContain('strong cold wind, dry grass hissing.');
  expect(request?.prompt).toContain('No people');
  expect(request?.prompt).not.toMatch(/\p{Script=Han}/u);
  expect(request?.extra).toMatchObject({ duration: 12 });
  expect(request?.references).toHaveLength(1);
  const timeline = await readTimeline();
  const [pass] = timeline.bedPasses ?? [];
  expect(pass).toMatchObject({ startMs: 0, shotIds: [context.shot.id] });
  expect(timeline.bedPasses?.at(-1)?.endMs).toBe(timeline.durationMs);
  // -28 LUFS 的一声纯音，峰值大约 0.05。
  const levels = await levelsOf(pass?.mediaId ?? '');
  expect(Math.max(...levels)).toBeGreaterThan(0.02);
  expect(Math.max(...levels)).toBeLessThan(0.12);
  // 环境声不算出图，不会出现在地点的候选里。
  const url = `/api/locations/${location.id}/image-generation`;
  expect((await context.me.send('GET', url)).json().candidates).toEqual([]);
  await writeLocation('light rain');
  expect(await stateOf('bed')).toBe('stale');
});

test('机器没开时等着，能取消；停了再启动接着取回来', async () => {
  await film();
  await context.omni.turnOff();
  const batch = await submit({ beds: false });
  const { items } = await quote();
  const jobId = items[0]?.jobId ?? '';
  await expect.poll(async () => (await context.me.readJob(jobId)).stall).toBe('off');
  expect((await act({ id: jobId }, 'cancel')).statusCode).toBe(200);
  await context.omni.turnOnAgain();
  expect(await stateOf('field')).toBe('none');
  expect((await context.me.send('GET', `/api/batches/${batch.requestId}`)).json()).toMatchObject({
    cancelled: 1,
  });

  context.omni.state.runMs = null;
  await submit({ beds: false });
  const again = (await quote()).items[0]?.jobId ?? '';
  await wait({ id: again }, 'submitted');
  await stop('kill');
  context.omni.finishRunning();
  await start();
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
});

test('归档的作品：不能提；还没交出去的先不交，取回来再接着', async () => {
  await film();
  await stop();
  const { fingerprint } = await quote({ beds: false });
  const { id } = context.shot.work;
  await context.me.post('/api/works/archive', { workIds: [id] });
  const body = {
    ...{ scope: scopeOf(context.shot), beds: false },
    ...{ requestId: crypto.randomUUID(), fingerprint },
  };
  const refused = await context.me.send('POST', '/api/sounds', { body });
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  await context.me.post('/api/works/restore', { workIds: [id] });
  await submit({ beds: false });
  await context.me.post('/api/works/archive', { workIds: [id] });
  await start();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await stateOf('field')).toBe('busy');
  await context.me.post('/api/works/restore', { workIds: [id] });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
});

test('打开“拍好自动补”之后，新拍好的自动补上；几个候选的等选好，没做成的不再自动来', async () => {
  await record(context.shot, 1.5);
  await writeEnglish(context.shot);
  const { id: workId, version } = (
    await context.me.send('GET', `/api/works/${context.shot.work.id}`)
  ).json();
  const response = await context.me.send('PATCH', `/api/works/${workId}`, {
    body: change(version, { fillsSound: true }),
  });
  expect(response.json()).toMatchObject({ fillsSound: true });
  // 和收费的图一起提、要主人批准时，看得到之后还会再用一次机器。
  await chooseImages(context.me);
  const agent = await connectAgent(context.studio);
  const scope = scopeOf(context.shot);
  const images = [{ lookId: context.shot.cast[0]?.lookId }];
  const asked = await agent.use('generate', { scope, images, owner_words: '拍吧' });
  const url = `/api/approvals/${asked.data.approvalId}`;
  const { items } = (await context.me.send('GET', url)).json();
  expect(items[0].warnings.join()).toContain('自动补现场声');
  await agent.use('withdraw_approval', { approvalId: asked.data.approvalId });
  await agent.leave();
  await start();
  const { me } = context;
  const first = await wait(await me.submitVideo(await me.readShot(context.shot.id)), 'succeeded');
  await expect.poll(() => stateOf('field'), { timeout: 40_000 }).toBe('done');
  const sounds = () =>
    context.studio.db
      .selectFrom('jobs')
      .select('source_job_id')
      .where('kind', '=', 'sound')
      .execute();
  expect(await sounds()).toEqual([{ source_job_id: first.id }]);
  // 又拍一条，没有选用之前不补。
  const second = await wait(await me.submitVideo(await me.readShot(context.shot.id)), 'succeeded');
  await new Promise((resolve) => setTimeout(resolve, 7000));
  expect(await sounds()).toHaveLength(1);
  const body = { jobId: second.id, replaces: null };
  await me.send('POST', `/api/segments/${context.shot.segment.id}/selection`, { body });
  await expect.poll(async () => (await sounds()).length, { timeout: 20_000 }).toBe(2);
});

test('自动补：前面很多补不了的挡不住后面的；机器上是草稿时等换成原版；取消了的不再自动来', async () => {
  const { me, studio } = context;
  const { id: workId, version } = (
    await me.send('GET', `/api/works/${context.shot.work.id}`)
  ).json();
  await me.send('PATCH', `/api/works/${workId}`, { body: change(version, { fillsSound: true }) });
  await choose(context.shot, 'self-hosted-fasth3');
  context.omni.state.models = [FASTH3];
  const video = await film();
  // 60 段写了中文的声音，补不了，排在前面。
  const { rows } = await studio.pool.query(
    `with own as (select shots.id as shot_id, shots.segment_id from shots where id = $1),
      made as (
        select gen_random_uuid() as segment, gen_random_uuid() as shot, n,
          ('00000000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid as job
        from generate_series(1, 60) as n
      ), segment as (
        insert into segments select (jsonb_populate_record(null::segments, to_jsonb(old) || jsonb_build_object(
          'id', segment, 'save_id', gen_random_uuid()))).* from made, own join segments as old on old.id = own.segment_id
      ), shot as (
        insert into shots select (jsonb_populate_record(null::shots, to_jsonb(old) || jsonb_build_object(
          'id', shot, 'segment_id', segment, 'request_id', gen_random_uuid(), 'number', 1000 + n,
          'position', 1000 + n, 'english', old.english || '{"sound": "脚步声"}'))).*
        from made, own join shots as old on old.id = own.shot_id
      )
      insert into jobs select (jsonb_populate_record(null::jobs, to_jsonb(old) || jsonb_build_object(
        'id', job, 'request_id', gen_random_uuid(), 'segment_id', segment, 'shot_id', shot,
        'provider_job_id', 'copy-' || n))).* from made, jobs as old where old.id = $2 returning id`,
    [context.shot.id, video.id],
  );
  expect(rows).toHaveLength(60);
  const sounds = () =>
    studio.db.selectFrom('jobs').select(['id', 'status']).where('kind', '=', 'sound').execute();
  await new Promise((resolve) => setTimeout(resolve, 7000));
  expect(await sounds()).toEqual([]);
  // 刚看过的要等一分钟才再看，重新启动就马上看。
  await stop();
  context.omni.state.models = [FULL_H3];
  context.omni.state.runMs = null;
  await start();
  await expect.poll(async () => (await sounds()).length, { timeout: 30_000 }).toBe(1);
  const [made] = await sounds();
  await wait({ id: made?.id ?? '' }, 'submitted');
  await act({ id: made?.id ?? '' }, 'cancel');
  await wait({ id: made?.id ?? '' }, 'cancelled');
  await new Promise((resolve) => setTimeout(resolve, 7000));
  expect(await sounds()).toHaveLength(1);
});

test('agent 补声音不收费，主人说过就直接做；读得到结果，也能关掉', async () => {
  await film();
  await writeLocation('strong cold wind');
  const agent = await connectAgent(context.studio);
  const input = { scope: { kind: 'episode', id: context.shot.episode.id }, sound: 'missing' };
  const seen = await agent.use('quote', input);
  expect(seen.text).toContain('能补1 段的现场声、1 个地点的环境声');
  expect(seen.data.items).toHaveLength(2);
  expect(seen.text).toContain('也不用主人在网页上批准');
  const sent = await agent.use('generate', { ...input, owner_words: '补上现场声' });
  expect(sent.text).toContain('提交了 2 条声音，用主人自己的机器，不收费，不用批准');
  expect(sent.data).toMatchObject({ batchId: expect.any(String), jobs: 2 });
  await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
  await expect.poll(() => stateOf('bed'), { timeout: 30_000 }).toBe('done');
  const final = await agent.use('read_final', { episodeId: context.shot.episode.id });
  expect(final.data.shots[0]).toMatchObject({ fieldSound: '放着' });
  await agent.use('edit_final', {
    ...{ episodeId: context.shot.episode.id, version: final.data.version, bedVolume: 0 },
    shots: [{ shotId: context.shot.id, jobId: final.data.shots[0].jobId, fieldSound: false }],
  });
  const timeline = await readTimeline();
  expect(timeline.bedPasses).toBeUndefined();
  expect(pictureOf(timeline).fieldId).toBeUndefined();
  await agent.leave();
});

test('收不收费看模型表：同一台机器写成收费的，agent 就要提给主人批准，也要有预算', async () => {
  await film();
  await writeLocation('strong cold wind');
  const model = findVideoModel('self-hosted-h3') as { free: boolean };
  model.free = false;
  try {
    const agent = await connectAgent(context.studio);
    const input = { scope: { kind: 'episode', id: context.shot.episode.id }, sound: 'missing' };
    const words = { owner_words: '补上现场声' };
    const workId = context.shot.work.id;
    await context.me.setBudget(workId, null);
    const refused = await agent.tryUse('generate', { ...input, ...words });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('是收费的')]);
    await context.me.setBudget(workId, 1000);
    const sent = await agent.use('generate', { ...input, ...words });
    expect(sent.text).toContain('提了一份等主人批准：做 2 条声音');
    expect(await stateOf('field')).toBe('none');
    const url = `/api/approvals/${sent.data.approvalId}`;
    const approval = (await context.me.send('GET', url)).json();
    expect(approval).toMatchObject({ free: false, changes: [] });
    expect(approval.items).toHaveLength(2);
    await context.me.post(`${url}/approve`, { fingerprint: approval.fingerprint });
    await expect.poll(() => stateOf('field'), { timeout: 30_000 }).toBe('done');
    await agent.leave();
  } finally {
    model.free = true;
  }
});
