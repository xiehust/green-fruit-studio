import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudioVideo } from '@green-fruit/media';
import { findVideoModel, type VideoModel } from '@green-fruit/models';
import type { Job, Shot } from '@green-fruit/shared';
import { expect, test, vi } from 'vitest';
import { prepareVideo } from '../../../packages/models/src/segment-video.ts';
import { selfHostedPrompt } from '../../../packages/models/src/self-hosted-magi-2.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import type { OmniJob } from '../../../test/support/vllm-omni.ts';
import { expectRecordsHaveFiles } from '../../api/test/support.ts';
import { messages } from './magi-support.ts';
import { FREE, MODEL, RELEASED, selfHostedForEachTest } from './self-hosted-support.ts';
import { costOf } from './support.ts';

const { context, start, choose, wait, until, act } = selfHostedForEachTest();

/** 给这个镜头的第一句台词上传录音。 */
async function record(own: Shot, seconds = 1.5) {
  const [line] = (await context.me.shotJobs(own.id)).lines;
  if (!line) throw new Error('没有台词');
  const query = new URLSearchParams({
    requestId: crypto.randomUUID(),
    fingerprint: line.fingerprint,
  });
  const response = await context.me.send('POST', `/api/lines/${line.lineId}/recordings?${query}`, {
    body: await makeRecording({ seconds }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(response.statusCode, response.body).toBe(204);
}
async function secondsOf(bytes: Buffer): Promise<number> {
  const path = join(tmpdir(), `green-fruit-${crypto.randomUUID()}.wav`);
  await writeFile(path, bytes);
  return (await inspectAudioVideo(path)).durationMs / 1000;
}

test('从提交到保存：不收钱，每次换一个种子并记下来，成片长两帧也收下', async () => {
  expect(context.provider).toMatchObject({ baseUrl: context.omni.url, key: null });
  await start();
  const job = await context.me.submitVideo(context.shot);
  expect(job).toMatchObject({ simulated: false, free: true, estimatedCents: 0, canCancel: true });
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual(FREE);
  await wait(await context.me.submitVideo(context.shot), 'succeeded');

  const [first, second] = [...context.omni.jobs.values()].map(({ request }) => request);
  expect(first).toMatchObject({ seconds: 5, size: '720x1280', fps: '25', steps: '16' });
  expect(first?.extra.first_frame).toBe(false);
  expect(Number(first?.seed)).toBeGreaterThanOrEqual(0);
  expect(first?.seed).not.toBe(second?.seed);
  expect(messages(done)).toContain(`随机种子 ${first?.seed}`);
  expect(context.omni.requests.every(({ authorization }) => authorization === undefined)).toBe(
    true,
  );
  const { spending, candidates } = await context.me.shotJobs(context.shot.id);
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  expect(candidates).toHaveLength(2);
  await expectRecordsHaveFiles(context.studio);
});

test('有录音：整段锁住留在成片里，不占参考素材，台词仍然写进提示词', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await record(context.shot);
  await choose(context.shot);
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [{ request }] = [...context.omni.jobs.values()] as [OmniJob];
  expect(request.audioMask).toBe(0);
  // 比请求的 5 秒长一点：成片会多出两帧，录音不够长的地方会由模型自己编出声音。
  expect(await secondsOf(request.sourceAudio ?? Buffer.alloc(0))).toBeCloseTo(5.5, 1);
  expect(request.references.every(({ type }) => type.startsWith('image/'))).toBe(true);
  expect(request.prompt).toContain('speaks in Mandarin Chinese: “你来了。”');
  // 图片从 0 编号，提示词里从 ref_1 开始。
  const { reference_groups: groups = [] } = request.extra;
  expect(groups).toEqual(request.references.map((_, image) => ({ image })));
  expect(request.prompt).toContain(`ref_${groups.length}`);
  expect(request.prompt).not.toContain(`ref_${groups.length + 1}`);
});

test('配音只是模拟的提示音：不发给机器，写明由它自己念', async () => {
  context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
  await start();
  const [speech] = (await context.me.speak(context.shot.id)).jobs;
  await wait(speech as Job, 'succeeded');
  await choose(context.shot);
  const preview = await context.me.preview(context.shot);
  expect(preview.simulatedSpeech).toBe(false);
  expect(preview.notes.join()).toContain('这次不发给模型');
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [made] = [...context.omni.jobs.values()];
  expect(made?.request).toMatchObject({ sourceAudio: null, audioMask: null });
  expect(made?.request.prompt).toContain('“你来了。”');
});

test('改成只参考音色：每个人一段，排在图片后面，太短的补到 2 秒', async () => {
  const model = findVideoModel(MODEL) as VideoModel;
  const spy = vi
    .spyOn(model, 'prepare')
    .mockImplementation((segment, options) =>
      prepareVideo(selfHostedPrompt('voices'), segment, options),
    );
  try {
    context.shot = (await context.me.newReadyShot({ texts: ['你来了。'] })).shot;
    await record(context.shot);
    await choose(context.shot);
    await start();
    await wait(await context.me.submitVideo(context.shot), 'succeeded');
  } finally {
    spy.mockRestore();
  }
  const [made] = [...context.omni.jobs.values()];
  const request = made?.request;
  const voice = request?.references.at(-1);
  expect(voice?.type).toBe('audio/wav');
  expect(await secondsOf(voice?.bytes ?? Buffer.alloc(0))).toBeCloseTo(2, 1);
  expect(request?.extra.reference_groups?.at(-1)).toEqual({ audio: 0 });
  expect(request?.sourceAudio).toBeNull();
  const mark = `ref_${request?.references.length}`;
  expect(request?.prompt).toContain(`${mark}：人物1的声音样本`);
  expect(request?.prompt).toContain(`in the voice of ${mark}: “你来了。”`);
});

test('一次只做一条，多的排队；排队的和正在做的都能取消', async () => {
  context.omni.state.runMs = null;
  await start();
  const first = await context.me.submitVideo(context.shot);
  await until(first, ({ providerStatus }) => providerStatus === 'running');
  const second = await context.me.submitVideo(context.shot);
  const third = await context.me.submitVideo(context.shot);
  for (const job of [second, third]) {
    expect(await until(job, (one) => one.providerStatus === 'queued')).toMatchObject({
      canCancel: true,
      canStopWaiting: false,
    });
  }
  expect((await act(second, 'cancel')).statusCode).toBe(200);
  await wait(second, 'cancelled');
  expect((await act(first, 'cancel')).statusCode).toBe(200);
  expect(costOf(await wait(first, 'cancelled'))).toEqual(RELEASED);
  expect(context.omni.count('delete')).toBe(2);
  await until(third, ({ providerStatus }) => providerStatus === 'running');
  context.omni.finishRunning();
  await wait(third, 'succeeded');
});

test('同一段还没有结果时，没有看过最新情况的页面不能再提交', async () => {
  const old = (await context.me.preview(context.shot)).quote?.fingerprint;
  await context.me.submitVideo(context.shot);
  const again = await context.me.send('POST', `/api/segments/${context.shot.segment.id}/videos`, {
    body: { requestId: crypto.randomUUID(), fingerprint: old, scenario: 'success' },
  });
  expect([again.statusCode, again.json().error]).toEqual([409, 'quote_changed']);
  expect((await context.me.preview(context.shot)).pending).toMatchObject({ count: 1 });
});

test.each([
  ['secret-in-message: CUDA out of memory', '显存不够'],
  ['secret-in-message: Traceback', '生成失败'],
])('机器说失败：写明怎么办，不留原文', async (failure, reason) => {
  context.omni.state.outcome = 'failed';
  context.omni.state.failure = failure;
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain(reason);
  expect(costOf(failed)).toEqual(RELEASED);
});

test.each([
  [400, '不合要求'],
  [422, '不合要求'],
  [500, '服务器出错'],
])('提交时就被拒绝（%d）：直接结束，不再试', async (status, reason) => {
  context.omni.next('create', () => ({ status, body: { detail: 'secret-in-message' } }));
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain(reason);
  expect(context.omni.count('create')).toBe(1);
});

test('下载时还没有准备好、中途断开：再试，不当成视频存下来', async () => {
  context.omni.next('content', () => ({
    status: 404,
    body: { detail: 'Generation is still in-progress' },
  }));
  context.omni.next('content', ({ response, proceed }) => {
    const { body } = proceed();
    const video = body as Buffer;
    response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': video.length });
    response.write(video.subarray(0, video.length / 2), () => response.destroy());
    return null;
  });
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(context.omni.count('content')).toBe(3);
  expect(context.omni.count('create')).toBe(1);
  await expectRecordsHaveFiles(context.studio);
});
