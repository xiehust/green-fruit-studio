import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Job, Scenario } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';

const run = promisify(execFile);
let studio: Studio;
let worker: Worker;
let me: ReturnType<typeof settingsClient>;

beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  worker = await startWorker(studio);
});
afterEach(async () => {
  await worker.stop();
  await studio.stop();
});

const wait = (job: Pick<Job, 'id'>, status: Job['status']) =>
  waitForJob(me.readJob, job.id, status);
/** 厂商实际收到了几次。 */
const received = async (kind: 'video' | 'speech' = 'video') =>
  (await studio.db.selectFrom('simulated_requests').selectAll().where('kind', '=', kind).execute())
    .length;
const costOf = ({ costCents, costState }: Job) => ({ costCents, costState });
const spendingOf = async (shotId: string) => (await me.shotJobs(shotId)).spending.simulated;

/** 某一段时间里的最大音量，单位 dB。完全静音时很小。 */
async function loudness(mediaId: string, start: number, end: number): Promise<number> {
  const { stderr } = await run('ffmpeg', [
    ...['-hide_banner', '-nostdin', '-i', studio.media.localPath(mediaId)],
    ...['-af', `atrim=${start}:${end},volumedetect`, '-vn', '-f', 'null', '-'],
  ]);
  return Number(/max_volume: (\S+) dB/.exec(stderr)?.[1] ?? Number.NaN);
}

test('配音、报价、生成视频、播放：费用按实际用量结算，依据完整保存', async () => {
  const { shot, look, location } = await me.newReadyShot({
    texts: ['你说过会等我的。', '我来了。'],
  });
  expect((await me.preview(shot)).problems).toEqual(['镜头 1 有 2 句台词还没有配音']);

  const { jobs, spending } = await me.speak(shot.id);
  // 7 个汉字加 1 个句号是 15 个字符，3 个汉字加 1 个句号是 7 个，各不足一分按一分算。
  expect(spending.simulated).toEqual({ reservedCents: 2, settledCents: 0 });
  for (const job of jobs) await wait(job, 'succeeded');
  const spoken = await me.shotJobs(shot.id);
  expect(spoken.spending).toEqual({
    simulated: { reservedCents: 0, settledCents: 2 },
    real: { reservedCents: 0, settledCents: 0 },
  });
  expect(spoken.lines.map((line) => [line.pending, line.take?.contentType])).toEqual([
    [false, 'audio/wav'],
    [false, 'audio/wav'],
  ]);

  const { quote, request, estimated } = await me.preview(shot);
  expect({ cents: quote?.cents, simulated: quote?.simulated, estimated }).toEqual({
    cents: 250,
    simulated: true,
    estimated: false,
  });
  const submitted = await me.submitVideo(shot);
  expect(submitted).toMatchObject({ status: 'queued', estimatedCents: 250, costCents: 250 });
  const done = await wait(submitted, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
  expect(done.result).toMatchObject({ contentType: 'video/mp4' });
  expect(Math.abs((done.result?.durationMs ?? 0) - 5000)).toBeLessThan(100);
  expect(await received()).toBe(1);

  // 画幅正确；声音就是排好的配音：两句话的时间有声音，结尾是静音。
  const mediaId = done.result?.mediaId ?? '';
  const record = await studio.db
    .selectFrom('media_files')
    .selectAll()
    .where('id', '=', mediaId)
    .executeTakeFirstOrThrow();
  expect([record.width, record.height]).toEqual([768, 1366]);
  expect(await loudness(mediaId, 0.6, 1.5)).toBeGreaterThan(-20);
  expect(await loudness(mediaId, 4.2, 4.9)).toBeLessThan(-60);

  // 播放时按段读取。
  const part = await me.send('GET', `/api/media/${mediaId}`, { headers: { range: 'bytes=0-99' } });
  expect([part.statusCode, part.rawPayload.length]).toEqual([206, 100]);

  // 用的是哪一版定稿、哪次配音、什么提示词和素材，都留在任务里。
  const row = await studio.db
    .selectFrom('jobs')
    .select('input')
    .where('id', '=', done.id)
    .executeTakeFirstOrThrow();
  expect(row.input).toMatchObject({
    request: { prompt: request?.prompt, durationSeconds: 5, aspectRatio: '9:16', audio: true },
    snapshot: {
      location: { approvedId: location.approved[0]?.id },
      characters: [{ look: { approvedId: look.approved[0]?.id } }],
      shots: [
        {
          id: shot.id,
          lines: spoken.lines.map(({ lineId, take }) => ({
            id: lineId,
            speech: { mediaId: take?.mediaId },
          })),
        },
      ],
    },
  });
  const files = await studio.db
    .selectFrom('job_files')
    .innerJoin('media_files', 'media_files.id', 'job_files.media_id')
    .select(['job_files.role', 'media_files.id', 'media_files.content_type'])
    .where('job_id', '=', done.id)
    .orderBy('role')
    .orderBy('position')
    .execute();
  const imageIds = request?.materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  expect(files.filter((file) => file.role === 'material').map((file) => file.id)).toEqual([
    ...(imageIds ?? []),
    files.find((file) => file.content_type === 'audio/wav')?.id,
  ]);
  await expectRecordsHaveFiles(studio);
});

test.each<[Scenario, string]>([
  ['failed', '生成失败'],
  ['moderation', '审核不通过'],
])('%s：说明原因，释放预算，不自动重试', async (scenario, reason) => {
  const { shot } = await me.newReadyShot({ texts: ['好。'] });
  const [speech] = (await me.speak(shot.id, scenario)).jobs;
  const failed = await wait(speech as Job, 'failed');
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });

  const [retried] = (await me.speak(shot.id)).jobs;
  await wait(retried as Job, 'succeeded');
  const video = await wait(await me.submitVideo(shot, scenario), 'failed');
  expect(video.problem).toContain(reason);
  expect(costOf(video)).toEqual({ costCents: 0, costState: 'released' });
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 1 });
  expect([await received(), await received('speech')]).toEqual([1, 2]);
});

test.each<Scenario>(['query_errors', 'link_expired', 'slow_download'])(
  '%s：最后成功，只提交一次，费用只算一次',
  async (scenario) => {
    const { shot } = await me.newReadyShot();
    const done = await wait(await me.submitVideo(shot, scenario), 'succeeded');
    expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
    expect(done.problem).toBe('');
    expect(await received()).toBe(1);
    expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
  },
);

test('下载几次都不行时变成下载失败，费用照算；手动重试只重新下载，不重新生成', async () => {
  const { shot } = await me.newReadyShot();
  const failed = await wait(await me.submitVideo(shot, 'download_broken'), 'download_failed');
  expect(failed.problem).toContain('下载地址连不上');
  expect(costOf(failed)).toEqual({ costCents: 250, costState: 'settled' });
  await me.post(`/api/jobs/${failed.id}/retry-download`);
  const done = await wait(failed, 'succeeded');
  expect(done.result).not.toBeNull();
  expect(await received()).toBe(1);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
});

test('厂商还在排队时可以取消并释放预算；已经开始生成就不能取消', async () => {
  const { shot } = await me.newReadyShot();
  const waiting = await me.submitVideo(shot, 'long_queue');
  await expect.poll(async () => (await me.readJob(waiting.id)).providerStatus).toBe('queued');
  await me.post(`/api/jobs/${waiting.id}/cancel`);
  const cancelled = await wait(waiting, 'cancelled');
  expect(costOf(cancelled)).toEqual({ costCents: 0, costState: 'released' });
  const [request] = await studio.db.selectFrom('simulated_requests').selectAll().execute();
  expect(request?.cancelled_at).not.toBeNull();

  await worker.stop();
  worker = await startWorker(studio, { stepMs: 1500 });
  const started = await me.submitVideo(shot);
  await expect
    .poll(async () => (await me.readJob(started.id)).providerStatus, { timeout: 10_000 })
    .toBe('running');
  await me.post(`/api/jobs/${started.id}/cancel`);
  const done = await wait(started, 'succeeded');
  expect(done.events.map((event) => event.message).join()).toContain('没有取消');
  expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
});

/** 视频提交超时，任务停在状态不明。 */
async function unknownVideo() {
  const { shot } = await me.newReadyShot();
  const job = await wait(await me.submitVideo(shot, 'submit_timeout'), 'unknown');
  expect(costOf(job)).toEqual({ costCents: 250, costState: 'reserved' });
  expect(await received()).toBe(1);
  return { shot, job };
}

test('状态不明：填写厂商编号后接着查，不重新提交，结果和费用都正确', async () => {
  const { shot, job } = await unknownVideo();
  const clues = (await me.send('GET', `/api/jobs/${job.id}/clues`)).json();
  expect(clues).toEqual([expect.objectContaining({ durationSeconds: 5, aspectRatio: '9:16' })]);
  const { providerJobId } = clues[0];
  await me.post(`/api/jobs/${job.id}/resolve`, { action: 'provider_id', providerJobId });
  const done = await wait(job, 'succeeded');
  expect(done.providerJobId).toBe(providerJobId);
  expect(
    done.events.find((event) => event.by === 'owner' && event.message.includes('填写厂商编号')),
  ).toBeDefined();
  expect(await received()).toBe(1);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
  // 已经有了归属，不再列为线索。
  expect((await me.send('GET', `/api/jobs/${job.id}/clues`)).json()).toEqual([]);
});

test('状态不明：填错编号时回到状态不明，继续占用预算；别的任务的编号不能用', async () => {
  const { shot, job } = await unknownVideo();
  await me.post(`/api/jobs/${job.id}/resolve`, { action: 'provider_id', providerJobId: 'no-such' });
  await expect
    .poll(async () => (await me.readJob(job.id)).problem, { timeout: 10_000 })
    .toContain('查不到这个编号');
  const back = await wait(job, 'unknown');
  expect(costOf(back)).toEqual({ costCents: 250, costState: 'reserved' });
  expect(back.providerJobId).toBeNull();

  const other = await wait(await me.submitVideo(shot), 'succeeded');
  const response = await me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: other.providerJobId },
  });
  expect([response.statusCode, response.json().message]).toEqual([
    409,
    '这个厂商编号已经属于另一个任务，请核对',
  ]);
});

test('状态不明：确认没有提交时释放预算；确认已经扣费时照记；都留下是谁决定的', async () => {
  const { shot, job } = await unknownVideo();
  await me.post(`/api/jobs/${job.id}/resolve`, { action: 'not_submitted' });
  const released = await me.readJob(job.id);
  expect([released.status, costOf(released)]).toEqual([
    'cancelled',
    { costCents: 0, costState: 'released' },
  ]);
  expect(released.events.at(-1)).toMatchObject({
    by: 'owner',
    message: expect.stringContaining('没有收到'),
  });
  // 处理过就不能再处理第二次。
  const again = await me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'charged' },
  });
  expect([again.statusCode, again.json().error]).toEqual([409, 'job_moved_on']);

  const second = await wait(await me.submitVideo(shot, 'submit_timeout'), 'unknown');
  await me.post(`/api/jobs/${second.id}/resolve`, { action: 'charged' });
  const charged = await me.readJob(second.id);
  expect([charged.status, costOf(charged)]).toEqual([
    'failed',
    { costCents: 250, costState: 'settled' },
  ]);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
});

test('配音状态不明时不能重做同一句，处理之后可以', async () => {
  const { shot } = await me.newReadyShot({ texts: ['好。'] });
  const [job] = (await me.speak(shot.id, 'submit_timeout')).jobs as [Job];
  await wait(job, 'unknown');
  const refused = await me.trySpeak(shot.id);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
  const wrong = await me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: 'x' },
  });
  expect(wrong.statusCode).toBe(400);
  await me.post(`/api/jobs/${job.id}/resolve`, { action: 'not_submitted' });
  const [retried] = (await me.speak(shot.id)).jobs as [Job];
  await wait(retried, 'succeeded');
});

test('改了台词或换了音色，旧配音不再用；改回来又能用', async () => {
  const { shot, character } = await me.newReadyShot({ texts: ['你好。'] });
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  await wait(job, 'succeeded');
  const take = async () => (await me.shotJobs(shot.id)).lines[0]?.take?.mediaId;
  const original = await take();
  expect(original).toBeDefined();

  const [line] = shot.lines;
  const changed = await me.saveShot(shot, { lines: [{ ...line, text: '再见。' }] });
  expect(await take()).toBeUndefined();
  expect((await me.preview(changed)).quote).toBeNull();
  // 语气只写进提示词，不影响配音。
  await me.saveShot(changed, { lines: [{ ...line, tone: '低声' }] });
  expect(await take()).toBe(original);

  const voice = (voiceId: string, version: number) =>
    me.send('PATCH', `/api/characters/${character.id}`, {
      body: { version, saveId: crypto.randomUUID(), voiceId },
    });
  await voice('simulated:elder', 2);
  expect(await take()).toBeUndefined();
  await voice('simulated:young-woman-calm', 3);
  expect(await take()).toBe(original);
});

test('删除镜头后，任务继续做完，花费和结果都还在作品里', async () => {
  const { work, shot } = await me.newReadyShot();
  const job = await me.submitVideo(shot);
  expect((await me.send('DELETE', `/api/shots/${shot.id}`)).statusCode).toBe(204);
  const done = await wait(job, 'succeeded');
  expect(done).toMatchObject({ shotId: null, shotNumber: 1 });
  const all = (await me.send('GET', `/api/works/${work.id}/jobs`)).json();
  expect(all.budget.spending.simulated).toEqual({ reservedCents: 0, settledCents: 250 });
  expect(all.jobs[0].result.mediaId).toBe(done.result?.mediaId);
  expect((await me.send('GET', `/api/media/${done.result?.mediaId}`)).statusCode).toBe(200);
});
