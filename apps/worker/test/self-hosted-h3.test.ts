import { type Job, PREVIZ_VERSIONS_KEPT, type SegmentPreviz } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { FULL_H3, type OmniJob } from '../../../test/support/vllm-omni.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { tidyPrevizes } from '../src/previzes.ts';
import { FREE, RELEASED, secondsOf, selfHostedForEachTest } from './self-hosted-support.ts';
import { costOf } from './support.ts';

const DRAFT = 'self-hosted-fasth3';
const FINAL = 'self-hosted-h3';
const { context, start, stop, choose, record, wait, until, act } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: DRAFT,
});
const sent = () => ([...context.omni.jobs.values()] as [OmniJob]).map(({ request }) => request);

/** WAV 里最响的一个采样。静音是 0。 */
function loudest(wav: Buffer | null | undefined): number {
  if (!wav) throw new Error('没有发声音');
  const data = wav.subarray(wav.indexOf('data') + 8);
  let most = 0;
  for (let at = 0; at + 1 < data.length; at += 2)
    most = Math.max(most, Math.abs(data.readInt16LE(at)));
  return most;
}

/** 把这个镜头改成几秒。 */
async function last(seconds: number) {
  const { id, version } = context.shot;
  const body = change(version, { durationMs: seconds * 1000 });
  const response = await context.me.send('PATCH', `/api/shots/${id}`, { body });
  context.shot = response.json();
}

test('草稿：8 步，不写 flow_shift，每次换一个种子；不收钱', async () => {
  await start();
  const job = await context.me.submitVideo(context.shot);
  expect(job).toMatchObject({ simulated: false, free: true, estimatedCents: 0, canCancel: true });
  expect(job.modelLabel).toBe('自部署 H3（草稿）');
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual(FREE);
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [first, second] = sent();
  expect(first).toMatchObject({ size: '768x1344', fps: '24', steps: '8', flowShift: null });
  expect(first?.extra).toEqual({
    ...{ task: 'ref2va', duration: 5, audio_flow_shift: 3 },
    // 没有台词，锁一段静音，不然它会自己编出话来。
    audio_mode: 'lock_source',
  });
  expect(loudest(first?.sourceAudio)).toBe(0);
  expect(first?.seed).not.toBe(second?.seed);
  // 换行没有被表单改掉。
  expect(first?.prompt).toContain('subject_definitions:\n');
  expect(first?.prompt).not.toContain('\r');
  expect(first?.references.length).toBeGreaterThan(0);
  expect(first?.prompt).toContain(`<Picture ${first?.references.length}>`);
  expect(first?.prompt).not.toContain(`<Picture ${(first?.references.length ?? 0) + 1}>`);
  await expectRecordsHaveFiles(context.studio);
});

test('定稿：50 步，flow_shift 12；6 秒的成片有 6.58 秒，也收下', async () => {
  context.omni.state.models = [FULL_H3];
  await last(6);
  await choose(context.shot, FINAL);
  await start();
  const done = await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(done.modelLabel).toBe('自部署 H3（定稿）');
  expect(sent()[0]).toMatchObject({ steps: '50', flowShift: '12', seconds: 6 });
});

test('有录音：锁住，写进一个表单字段，盖得住整条视频；台词照官方的写法，没有音频编号', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await record(context.shot);
  await choose(context.shot);
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [request] = sent();
  expect(request?.extra.audio_mode).toBe('lock_source');
  expect(await secondsOf(request?.sourceAudio ?? Buffer.alloc(0))).toBeCloseTo(5.7, 1);
  expect(loudest(request?.sourceAudio)).toBeGreaterThan(1000);
  expect(request?.prompt).toContain('<d>[Chinese] 你来了。</d>');
  expect(request?.prompt).not.toContain('<Audio');
});

test('带着白模：画成视频排在参考图后面发过去，录音照样锁住；改了一版之后，旧的候选标可能过期', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await record(context.shot);
  await choose(context.shot);
  const url = `/api/segments/${context.shot.segment.id}/previz`;
  const save = async (height: number, replaces: string | null) =>
    (
      await context.me.post<SegmentPreviz>(url, {
        requestId: crypto.randomUUID(),
        code: `person('阿栀').walk([0, 2], [1, 0])\ncamera(1, { look: [0, 1, 0], height: ${height} })`,
        replaces,
      })
    ).current?.id ?? null;
  const first = await save(1, null);
  await start();
  // 五秒的白模要先画成视频，核少的机器要十几秒。
  await wait(await context.me.submitVideo(context.shot), 'succeeded', 60_000);
  const [request] = sent();
  const types = request?.references.map(({ type }) => type.split('/')[0]) ?? [];
  expect(types.indexOf('video')).toBe(types.length - 1);
  expect(types.filter((type) => type === 'video')).toHaveLength(1);
  expect(request?.extra.audio_mode).toBe('lock_source');
  expect(loudest(request?.sourceAudio)).toBeGreaterThan(1000);
  expect(request?.prompt).toContain('mannequin in <Video 1>');
  expect(request?.prompt).toContain('<d>[Chinese] 你来了。</d>');

  const candidate = async () => (await context.me.shotJobs(context.shot.id)).candidates[0];
  expect(await candidate()).toMatchObject({ expired: false });
  expect((await candidate())?.approvals).toContain('白模 第 1 版');
  let latest = await save(2, first);
  expect(await candidate()).toMatchObject({
    expired: true,
    changes: [{ what: '白模改过了', before: '第 1 版', after: '第 2 版' }],
  });
  // 照着它拍过的那一版，再旧也不当草稿清掉，不然候选上写着的打不开。没有拍过的照样清。
  for (let height = 3; height <= PREVIZ_VERSIONS_KEPT + 3; height += 1) {
    latest = await save(height, latest);
  }
  await context.studio.pool.query(`update previzes set created_at = now() - interval '3 days'`);
  await tidyPrevizes(context.studio);
  const { versions } = (await context.me.send('GET', url)).json<SegmentPreviz>();
  const numbers = versions.map(({ number }) => number);
  expect([numbers.length, numbers.at(-1), numbers.includes(2)]).toEqual([
    PREVIZ_VERSIONS_KEPT + 1,
    1,
    false,
  ]);
  await expectRecordsHaveFiles(context.studio);
}, 90_000);

test('最长的 15 秒，录音也写得下', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await last(15);
  await record(context.shot);
  await choose(context.shot);
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(await secondsOf(sent()[0]?.sourceAudio ?? Buffer.alloc(0))).toBeCloseTo(15.7, 1);
});

test('配音只是模拟的提示音：不发给机器，锁一段静音，提交之前写明没有声音', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await start();
  const [speech] = (await context.me.speak(context.shot.id)).jobs;
  await wait(speech as Job, 'succeeded');
  await choose(context.shot);
  const preview = await context.me.preview(context.shot);
  expect(preview.simulatedSpeech).toBe(false);
  expect(preview.notes.join()).toContain('做出来的没有声音');
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(loudest(sent()[0]?.sourceAudio)).toBe(0);
});

test('机器上是另一种权重：没有交上去就结束，写明该选哪个；认不出来的照选的交', async () => {
  context.omni.state.models = [FULL_H3];
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain('请改选“自部署 H3（定稿）”');
  expect(costOf(failed)).toEqual(RELEASED);
  expect(context.omni.count('create')).toBe(0);
  context.omni.state.models = ['/data/weights'];
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
});

test('问不到机器上是哪一种：连不上的等它，回答不对的结束，都不算状态不明', async () => {
  context.omni.next('models', ({ response }) => {
    response.destroy();
    return null;
  });
  await start();
  const job = await context.me.submitVideo(context.shot);
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('能取消；后台重启之后接着查，不重交；机器重新开过的停下', async () => {
  context.omni.state.runMs = null;
  await start();
  const first = await context.me.submitVideo(context.shot);
  await until(first, ({ providerStatus }) => providerStatus === 'running');
  expect((await act(first, 'cancel')).statusCode).toBe(200);
  await wait(first, 'cancelled');
  const second = await context.me.submitVideo(context.shot);
  await until(second, ({ providerStatus }) => providerStatus === 'running');
  await stop('kill');
  await start();
  context.omni.finishRunning();
  await wait(second, 'succeeded');
  expect(context.omni.count('create')).toBe(2);
  const third = await context.me.submitVideo(context.shot);
  await until(third, ({ providerStatus }) => providerStatus === 'running');
  context.omni.forget();
  expect((await wait(third, 'failed')).problem).toContain('多半是重新开过');
});
