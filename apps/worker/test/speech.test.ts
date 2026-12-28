import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Job } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { expectRecordsHaveFiles } from '../../api/test/support.ts';
import { costOf, studioForEachTest } from './support.ts';

const run = promisify(execFile);
const { context, wait, received } = studioForEachTest();

/** 某一段时间里的最大音量，单位 dB。完全静音时很小。 */
async function loudness(mediaId: string, start: number, end: number): Promise<number> {
  const { stderr } = await run('ffmpeg', [
    ...['-hide_banner', '-nostdin', '-i', context.studio.media.localPath(mediaId)],
    ...['-af', `atrim=${start}:${end},volumedetect`, '-vn', '-f', 'null', '-'],
  ]);
  return Number(/max_volume: (\S+) dB/.exec(stderr)?.[1] ?? Number.NaN);
}

test('配音、报价、生成视频、播放：费用按实际用量结算，依据完整保存', async () => {
  const { shot, look, location } = await context.me.newReadyShot({
    texts: ['你说过会等我的。', '我来了。'],
  });
  expect((await context.me.preview(shot)).problems).toEqual(['镜头 1 有 2 句台词还没有配音']);

  const { jobs, spending } = await context.me.speak(shot.id);
  // 7 个汉字加 1 个句号是 15 个字符，3 个汉字加 1 个句号是 7 个，各不足一分按一分算。
  expect(spending.simulated).toEqual({ reservedCents: 2, settledCents: 0 });
  for (const job of jobs) await wait(job, 'succeeded');
  const spoken = await context.me.shotJobs(shot.id);
  expect(spoken.spending).toEqual({
    simulated: { reservedCents: 0, settledCents: 2 },
    real: { reservedCents: 0, settledCents: 0 },
  });
  expect(spoken.lines.map((line) => [line.pending, line.take?.contentType])).toEqual([
    [false, 'audio/wav'],
    [false, 'audio/wav'],
  ]);

  const { quote, request, estimated } = await context.me.preview(shot);
  expect({ cents: quote?.cents, simulated: quote?.simulated, estimated }).toEqual({
    cents: 250,
    simulated: true,
    estimated: false,
  });
  const submitted = await context.me.submitVideo(shot);
  expect(submitted).toMatchObject({ status: 'queued', estimatedCents: 250, costCents: 250 });
  const done = await wait(submitted, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
  expect(done.result).toMatchObject({ contentType: 'video/mp4' });
  expect(Math.abs((done.result?.durationMs ?? 0) - 5000)).toBeLessThan(100);
  expect(await received()).toBe(1);

  // 画幅正确；声音就是排好的配音：两句话的时间有声音，结尾是静音。
  const mediaId = done.result?.mediaId ?? '';
  const record = await context.studio.db
    .selectFrom('media_files')
    .selectAll()
    .where('id', '=', mediaId)
    .executeTakeFirstOrThrow();
  expect([record.width, record.height]).toEqual([768, 1366]);
  expect(await loudness(mediaId, 0.6, 1.5)).toBeGreaterThan(-20);
  expect(await loudness(mediaId, 4.2, 4.9)).toBeLessThan(-60);

  // 播放时按段读取。
  const part = await context.me.send('GET', `/api/media/${mediaId}`, {
    headers: { range: 'bytes=0-99' },
  });
  expect([part.statusCode, part.rawPayload.length]).toEqual([206, 100]);

  // 用的是哪一版定稿、哪次配音、什么提示词和素材，都留在任务里。
  const row = await context.studio.db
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
  const files = await context.studio.db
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
  await expectRecordsHaveFiles(context.studio);
});

test('配音状态不明时不能重做同一句，处理之后可以', async () => {
  const { shot } = await context.me.newReadyShot({ texts: ['好。'] });
  const [job] = (await context.me.speak(shot.id, 'submit_timeout')).jobs as [Job];
  await wait(job, 'unknown');
  const refused = await context.me.trySpeak(shot.id);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
  const wrong = await context.me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: 'x' },
  });
  expect(wrong.statusCode).toBe(400);
  await context.me.post(`/api/jobs/${job.id}/resolve`, { action: 'not_submitted' });
  const [retried] = (await context.me.speak(shot.id)).jobs as [Job];
  await wait(retried, 'succeeded');
});

test('改了台词或换了音色，旧配音不再用；改回来又能用', async () => {
  const { shot, character } = await context.me.newReadyShot({ texts: ['你好。'] });
  const [job] = (await context.me.speak(shot.id)).jobs as [Job];
  await wait(job, 'succeeded');
  const take = async () => (await context.me.shotJobs(shot.id)).lines[0]?.take?.mediaId;
  const original = await take();
  expect(original).toBeDefined();

  const [line] = shot.lines;
  const changed = await context.me.saveShot(shot, { lines: [{ ...line, text: '再见。' }] });
  expect(await take()).toBeUndefined();
  expect((await context.me.preview(changed)).quote).toBeNull();
  // 语气只写进提示词，不影响配音。
  await context.me.saveShot(changed, { lines: [{ ...line, tone: '低声' }] });
  expect(await take()).toBe(original);

  const voice = (voiceId: string, version: number) =>
    context.me.send('PATCH', `/api/characters/${character.id}`, {
      body: { version, saveId: crypto.randomUUID(), voiceId },
    });
  await voice('simulated:elder', 2);
  expect(await take()).toBeUndefined();
  await voice('simulated:young-woman-calm', 3);
  expect(await take()).toBe(original);
});
