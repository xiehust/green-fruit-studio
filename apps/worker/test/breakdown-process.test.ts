import { RECOVER_ATTEMPTS_MAX } from '@green-fruit/jobs';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { readSource, SAMPLE_SCRIPT } from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { simulatedAnswer } from '../../../test/support/breakdowns.ts';
import {
  rejectBreakdownsOf,
  retryNow,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startTextProvider, type TextProvider } from '../../../test/support/text-provider.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { settingsClient } from '../../api/test/support.ts';

/** 真实的后台进程。 */
let studio: Studio;
let worker: Worker | null = null;
let me: ScriptClient;
let settings: ReturnType<typeof settingsClient>;
vi.setConfig({ testTimeout: 60_000 });

let fake: TextProvider;
beforeAll(async () => {
  fake = await startTextProvider('openai');
});
afterAll(() => fake.stop());

beforeEach(async () => {
  fake.respondWith({ text: '{}' });
  studio = await startStudio({
    config: { models: modelRuntimeFromEnv({ MODEL_ALLOWED_HOSTS: fake.host }) },
  });
  const client = await studio.signedIn('owner', 'admin');
  me = scriptClient(client);
  settings = settingsClient(client);
});
afterEach(async () => {
  await worker?.stop();
  worker = null;
  await studio.stop();
});

async function submit(text: string) {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, text);
  const ids = episodes.map((episode) => episode.id);
  await me.submit(work.id, ids);
  return { work, ids };
}
const jobOf = async (episodeId = '') => {
  const [job] = (await me.readEpisode(episodeId)).jobs;
  if (!job) throw new Error('没有任务');
  return job;
};
const wait = async (episodeId: string, status: 'succeeded' | 'failed') =>
  waitForJob(settings.readJob, (await jobOf(episodeId)).id, status);

test('几集一起拆，全部完成；能看到进度', async () => {
  const { ids } = await submit(SCRIPTS.多集 ?? '');
  worker = await startWorker(studio, { stepMs: 2000 });
  await expect
    .poll(async () => (await jobOf(ids[0])).receivedChars, { timeout: 15_000 })
    .toBeGreaterThan(0);
  expect((await jobOf(ids[0])).status).toBe('submitting');
  for (const id of ids) await wait(id, 'succeeded');
  expect((await me.latest(ids[1] ?? '')).content.scenes[0]?.location).toBe('长途车站');
});

test('请求途中强行结束：重启后标成中断，不自动重交；重试后正常', async () => {
  const { work, ids } = await submit(SAMPLE_SCRIPT.text);
  const [id = ''] = ids;
  worker = await startWorker(studio, { stepMs: 30_000 });
  await expect.poll(async () => (await jobOf(id)).status).toBe('submitting');
  await worker.kill();
  expect((await jobOf(id)).status).toBe('submitting');

  worker = await startWorker(studio);
  const job = await wait(id, 'failed');
  expect(job).toMatchObject({
    problem: '中断了，可能已经花了一点钱',
    costState: 'settled',
    simulated: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const { jobs, breakdowns } = await me.readEpisode(id);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]?.events.filter((event) => event.message === '正在提交给供应商')).toHaveLength(1);
  expect(breakdowns).toEqual([]);

  await me.submit(work.id, ids);
  await wait(id, 'succeeded');
  expect((await me.readEpisode(id)).breakdowns).toHaveLength(1);
});

test('还在排队时强行结束：重启后照常做完，只做一次', async () => {
  worker = await startWorker(studio);
  await worker.kill();
  const { ids } = await submit(SAMPLE_SCRIPT.text);
  worker = await startWorker(studio);
  const job = await wait(ids[0] ?? '', 'succeeded');
  expect(job.events.filter((event) => event.message === '正在提交给供应商')).toHaveLength(1);
});

// ---- 真实的接口，连的是本机的假供应商 ----

const good = async (episodeId = '') =>
  JSON.stringify(await simulatedAnswer(readSource((await me.readEpisode(episodeId)).paragraphs)));
const startRealWorker = async () => {
  worker = await startWorker(studio, { env: { MODEL_ALLOWED_HOSTS: fake.host } });
};
/** 选好假供应商的模型再提交。 */
async function submitReal() {
  const model = await chooseTextModel(me, { baseUrl: fake.baseUrl });
  return { ...(await submit(SAMPLE_SCRIPT.text)), model };
}

test('用主人设置的模型：第一次不合格，带着错误重问一次，按用量记账', async () => {
  const { work, ids, model } = await submitReal();
  const answer = await good(ids[0]);
  const bad = answer.replace('这么晚，还有车吗', '这么晚了，还有车吗');
  expect(bad).not.toBe(answer);
  fake.respondWith(({ body }) => ({
    text: JSON.stringify(body).includes('程序核对后发现这些问题') ? answer : bad,
  }));
  await startRealWorker();
  const job = await wait(ids[0] ?? '', 'succeeded');
  expect(fake.requests).toHaveLength(2);
  // 假供应商每次报告 120 个输入、34 个输出，每个一分钱。
  expect(job).toMatchObject({
    simulated: false,
    costCents: 2 * (120 + 34),
    usage: { inputTokens: 240, outputTokens: 68, cachedInputTokens: 200 },
  });
  expect((await me.readScripts(work.id)).budget.spending.real.settledCents).toBe(308);
  // 用过的模型不能删除，只能停用。
  const removed = await me.send('DELETE', `/api/text-models/${model.id}`);
  expect([removed.statusCode, removed.json().error]).toEqual([409, 'in_use']);
});

test('供应商正在回答时强行结束：重启后标成中断，供应商只收到过一次', async () => {
  const { work, ids } = await submitReal();
  const [id = ''] = ids;
  fake.respondWith({ text: '{"characters":[', after: 'hang' });
  await startRealWorker();
  await expect.poll(async () => (await jobOf(id)).receivedChars).toBeGreaterThan(0);
  await worker?.kill();
  await startRealWorker();
  const job = await wait(id, 'failed');
  expect(job.problem).toBe('中断了，可能已经花了一点钱');
  expect(job).toMatchObject({ costState: 'settled', costCents: job.estimatedCents });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(fake.requests).toHaveLength(1);

  fake.respondWith({ text: await good(id) });
  await me.submit(work.id, ids);
  await wait(id, 'succeeded');
  expect(fake.requests).toHaveLength(1);
});

test('排队时模型被停用：不联系供应商，不花钱；停用之后也不能再提交', async () => {
  const { work, ids, model } = await submitReal();
  await me.send('POST', `/api/text-models/${model.id}/disable`);
  await startRealWorker();
  const job = await wait(ids[0] ?? '', 'failed');
  expect(job).toMatchObject({ costState: 'released', costCents: 0 });
  expect(job.problem).toMatch(/已经停用。没有提交$/);
  expect(fake.requests).toHaveLength(0);

  const scripts = await me.readScripts(work.id);
  expect(scripts.model).toMatchObject({
    simulated: false,
    problem: expect.stringContaining('停用'),
  });
  const refused = await me.trySubmit(work.id, ids);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
});

test('排队时换成了别的模型：不发给它，不花钱', async () => {
  const { ids, model } = await submitReal();
  const changed = await me.send('PATCH', `/api/text-models/${model.id}`, {
    body: { version: model.version, saveId: crypto.randomUUID(), name: 'another-model' },
  });
  expect(changed.statusCode).toBe(200);
  await startRealWorker();
  const job = await wait(ids[0] ?? '', 'failed');
  expect(job).toMatchObject({ costState: 'released', costCents: 0 });
  expect(job.problem).toContain('现在的设置已经改了');
  expect(fake.requests).toHaveLength(0);
});

test('建不成拆分稿的任务：别的照常做，试满次数后标为失败，日志不重复', async () => {
  const { ids } = await submit(SAMPLE_SCRIPT.text);
  const broken = await jobOf(ids[0]);
  await rejectBreakdownsOf(studio, broken.id);
  worker = await startWorker(studio);
  const other = await submit(SAMPLE_SCRIPT.text);
  await wait(other.ids[0] ?? '', 'succeeded');
  const problem = `任务 ${broken.id} 上次中断了，但是处理不了`;
  await worker.printed(problem);
  expect((await jobOf(ids[0])).status).toBe('submitting');

  await retryNow(studio, broken.id, RECOVER_ATTEMPTS_MAX - 1);
  await wait(ids[0] ?? '', 'failed');
  await worker.printed(`试了 ${RECOVER_ATTEMPTS_MAX} 次都处理不了`);
  expect(worker.output().split(problem)).toHaveLength(2);
});

test('一次拆很多集，等着模型回答时，不挡住配音', async () => {
  fake.respondWith({ text: '{"characters":[', after: 'hang', keepAlive: true });
  const { shot } = await settings.newReadyShot({ texts: ['走吧。'] });
  await chooseTextModel(me, { baseUrl: fake.baseUrl });
  const episodes = Array.from({ length: 6 }, (_, index) => `第 ${index + 1} 集\n陆沉：走吧。`);
  const { ids } = await submit(episodes.join('\n'));
  await startRealWorker();
  try {
    await expect.poll(() => fake.requests.length).toBe(4);
    const { jobs } = await settings.speak(shot.id);
    for (const job of jobs) await waitForJob(settings.readJob, job.id, 'succeeded');
    expect(jobs).toHaveLength(1);
    // 拆分自己也有上限，多的还在排队。
    expect(fake.requests).toHaveLength(4);
    expect((await jobOf(ids[5])).status).toBe('queued');
  } finally {
    // 正常停止会一直等模型回答。
    await worker?.kill();
  }
});
