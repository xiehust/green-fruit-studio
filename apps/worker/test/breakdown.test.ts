import { recoverInterrupted, transitions } from '@green-fruit/jobs';
import {
  BREAKDOWN_PROMPT_VERSION,
  type BreakdownInput,
  type TextErrorCode,
  type TextModel,
  TextModelError,
  type TextRequest,
  type TextResult,
} from '@green-fruit/models';
import { textRuntimeFromEnv } from '@green-fruit/models/text';
import { readSource, SAMPLE_SCRIPT, shotsOf } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { simulatedAnswer } from '../../../test/support/breakdowns.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { settingsClient } from '../../api/test/support.ts';

/** 真实模型的各种回答，用假的模型代替，不联网。执行的代码和后台进程一样。 */
const HOST = '127.0.0.1:9';
let studio: Studio;
let me: ScriptClient;
let settings: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio({
    config: { text: textRuntimeFromEnv({ MODEL_ALLOWED_HOSTS: HOST }) },
  });
  const client = await studio.signedIn('owner', 'admin');
  me = scriptClient(client);
  settings = settingsClient(client);
});
afterAll(() => studio.stop());

const USAGE = { inputTokens: 100, outputTokens: 50, cachedInputTokens: 40 };
/** 100 个输入（包括缓存的）加 50 个输出，每个一分钱。 */
const CENTS = 100 + 50;
const NO_PRICE = { inputPerMillionCents: null, outputPerMillionCents: null };

/** 选好要花钱的模型，提交一集。地址是假的，不会去连。 */
async function submitReal(
  text: string = SAMPLE_SCRIPT.text,
  prices?: Parameters<typeof chooseTextModel>[1]['prices'],
) {
  await chooseTextModel(me, { baseUrl: `http://${HOST}/v1`, ...(prices ? { prices } : {}) });
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, text);
  const ids = episodes.map((episode) => episode.id);
  await me.submit(work.id, ids);
  const { paragraphs } = await me.readEpisode(ids[0] ?? '');
  return { work, ids, good: (await simulatedAnswer(readSource(paragraphs))) as Answer };
}
type Answer = { scenes: { shots: { lines: unknown[] }[] }[] };
const without = (answer: Answer, count: number): Answer => {
  const changed = structuredClone(answer);
  const shots = changed.scenes.flatMap((scene) => scene.shots);
  for (const shot of shots.filter((one) => one.lines.length > 0).slice(0, count)) shot.lines = [];
  return changed;
};

type Reply = Partial<TextResult> | Error;
/** 依次给出这些回答，记下收到的请求。 */
function fakeModel(...replies: Reply[]) {
  const requests: TextRequest[] = [];
  const model: TextModel = {
    label: '假的模型',
    simulated: false,
    async generateJson(request) {
      requests.push(request);
      const reply = replies[requests.length - 1];
      if (!reply) throw new Error('多问了一次');
      if (reply instanceof Error) throw reply;
      const raw = JSON.stringify(reply.value);
      request.onProgress?.(raw.length);
      return { raw, model: 'fake-model', usage: USAGE, requestId: null, value: null, ...reply };
    },
  };
  return { model, requests };
}
const failure = (
  code: TextErrorCode,
  partial: ConstructorParameters<typeof TextModelError>[2] = null,
) => new TextModelError(code, `提示：${code}`, partial);
const jobOf = async (episodeId = '') => {
  const [job] = (await me.readEpisode(episodeId)).jobs;
  if (!job) throw new Error('没有任务');
  return job;
};
const answersOf = (jobId: string) =>
  studio.db
    .selectFrom('job_answers')
    .selectAll()
    .where('job_id', '=', jobId)
    .orderBy('number')
    .execute();

test('一次就合格：按用量结算，花费计入作品', async () => {
  const { work, ids, good } = await submitReal();
  const queued = await jobOf(ids[0]);
  expect(queued.costState).toBe('reserved');
  expect(queued.costCents).toBeGreaterThan(0);
  const { model, requests } = fakeModel({ value: good });
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(1);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({
    status: 'succeeded',
    costState: 'settled',
    costCents: CENTS,
    usage: USAGE,
  });
  expect(job.events.map((event) => event.message)).toEqual([
    expect.stringContaining('已提交，占用预算'),
    '正在提交给供应商',
    '第 1 次回答全部合格',
    expect.stringMatching(/^拆成 3 场、\d+ 个镜头。用量：输入 100，输出 50$/),
  ]);
  expect((await me.readScripts(work.id)).budget.spending.real.settledCents).toBe(CENTS);
  expect((await me.latest(ids[0] ?? '')).problems).toEqual([]);
});

test('没有填单价：只记用量，不算花费', async () => {
  const { ids, good } = await submitReal(SAMPLE_SCRIPT.text, NO_PRICE);
  await runBreakdowns(studio, fakeModel({ value: good }).model);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ status: 'succeeded', costCents: 0, usage: USAGE });
  expect(job.events.at(-1)?.message).toContain('没有填单价，只记用量');
});

test('不合格时带着具体的错误重问一次，两次的用量都记下', async () => {
  const { ids, good } = await submitReal();
  const { model, requests } = fakeModel({ value: without(good, 1) }, { value: good });
  await runBreakdowns(studio, model);
  const [first, second] = requests;
  expect(second?.system).toBe(first?.system);
  // 原来的内容在最前面不变，供应商能用上缓存。
  expect(second?.user.startsWith(first?.user ?? '')).toBe(true);
  expect(second?.user).toContain(JSON.stringify(without(good, 1)));
  expect(second?.user).toContain('第 7 段的台词“这么晚，还有车吗？”没有镜头念');
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({
    status: 'succeeded',
    costCents: CENTS * 2,
    usage: { inputTokens: 200, outputTokens: 100, cachedInputTokens: 80 },
  });
  expect((await answersOf(job.id)).map((answer) => answer.problems.length)).toEqual([1, 0]);
  expect((await me.latest(ids[0] ?? '')).problems).toEqual([]);
});

test('两次都不合格：用丢得少的那次，写明哪里不对，只重问一次', async () => {
  const { ids, good } = await submitReal();
  const { model, requests } = fakeModel({ value: without(good, 1) }, { value: without(good, 3) });
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(2);
  const draft = await me.latest(ids[0] ?? '');
  expect(draft.problems).toEqual(['第 7 段的台词“这么晚，还有车吗？”没有镜头念']);
  expect(draft.issues.filter((issue) => issue.code === 'missing_line')).toHaveLength(1);
});

test.each<[string, Reply[], string, number]>([
  ['两次都是空的', [{ value: { scenes: [] } }, { value: {} }], '没有能用的镜头', 2 * CENTS],
  [
    '两次都不是 JSON',
    [
      failure('invalid_json', { raw: '好的', usage: USAGE }),
      failure('invalid_json', { raw: '嗯', usage: USAGE }),
    ],
    '没有能用的镜头',
    2 * CENTS,
  ],
  ['模型拒绝回答', [failure('refused', { raw: '不行', usage: USAGE })], '提示：refused', CENTS],
  ['内容不完整', [failure('truncated', { raw: '{"sce', usage: USAGE })], '提示：truncated', CENTS],
])('没有能用的内容，记为失败，花费照记：%s', async (_name, replies, problem, cents) => {
  const { ids } = await submitReal();
  const { model, requests } = fakeModel(...replies);
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(replies.length);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ status: 'failed', costState: 'settled', costCents: cents });
  expect(job.problem).toContain(problem);
  expect(await answersOf(job.id)).toHaveLength(replies.length);
  expect((await me.readEpisode(ids[0] ?? '')).breakdowns).toEqual([]);
});

test.each<TextErrorCode>([
  'unreachable',
  'unauthorized',
  'model_not_found',
  'rate_limited',
  'rejected',
])('确定没有执行（%s）：没有花钱，也不自动重试', async (code) => {
  const { ids } = await submitReal();
  const { model, requests } = fakeModel(failure(code));
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(1);
  expect(await jobOf(ids[0])).toMatchObject({
    status: 'failed',
    costState: 'released',
    costCents: 0,
    problem: `提示：${code}`,
  });
});

test.each<[string, Error]>([
  ['太久没有内容', failure('timeout')],
  ['中途断开', failure('interrupted')],
  ['不认识的错误', new Error('socket hang up')],
])('可能已经扣费（%s）：标成中断，按预计的记账，不自动重试；由人重试', async (_name, error) => {
  const { work, ids } = await submitReal();
  const { estimatedCents } = await jobOf(ids[0]);
  const { model, requests } = fakeModel(error);
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(1);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({
    status: 'failed',
    costState: 'settled',
    costCents: estimatedCents,
    problem: expect.stringMatching(/^中断了，可能已经花了一点钱/),
  });
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(1);

  await me.submit(work.id, ids);
  await runBreakdowns(studio);
  expect(await jobOf(ids[0])).toMatchObject({ status: 'succeeded' });
});

test('断开时已经给了用量：按用量记账', async () => {
  const { ids } = await submitReal();
  await runBreakdowns(
    studio,
    fakeModel(failure('interrupted', { raw: '{"scenes":[', usage: USAGE })).model,
  );
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ status: 'failed', costCents: CENTS, usage: USAGE });
  expect((await answersOf(job.id))[0]).toMatchObject({ raw: '{"scenes":[', value: null });
});

test('重问时出错：用已经付过钱的第一次回答', async () => {
  const { ids, good } = await submitReal();
  await runBreakdowns(
    studio,
    fakeModel({ value: without(good, 1) }, failure('rate_limited')).model,
  );
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ status: 'succeeded', costCents: CENTS });
  expect(job.events.at(-1)?.message).toContain('因为后来提示：rate_limited');
  expect((await me.latest(ids[0] ?? '')).problems).toHaveLength(1);
});

test('重问途中后台中断：重启后用已经存下的回答，不再请求', async () => {
  const { ids, good } = await submitReal();
  const { id, estimatedCents } = await jobOf(ids[0]);
  await transitions.startSubmitting(studio.db, id);
  await transitions.saveAnswer(studio.db, id, {
    number: 1,
    raw: 'raw',
    value: without(good, 1),
    problems: ['少了一句'],
    usage: USAGE,
  });
  expect(await recoverInterrupted(studio.db, new Set([id]))).toBe(0);
  expect(await recoverInterrupted(studio.db)).toBe(1);
  expect(await jobOf(ids[0])).toMatchObject({
    status: 'succeeded',
    costCents: CENTS + estimatedCents,
  });
  expect(shotsOf((await me.latest(ids[0] ?? '')).content)).toHaveLength(
    good.scenes.flatMap((scene) => scene.shots).length,
  );
  // 再检查一次，什么都不会变。
  expect(await recoverInterrupted(studio.db)).toBe(0);
});

test('几集里有一集失败，不影响其他集', async () => {
  const { ids, good } = await submitReal(SCRIPTS.多集);
  const { model } = fakeModel({ value: good }, failure('refused'), failure('rate_limited'));
  await runBreakdowns(studio, model);
  const statuses = [];
  for (const id of ids) statuses.push((await jobOf(id)).status);
  expect(statuses).toEqual(['succeeded', 'failed', 'failed']);
});

test('执行时只读提交时的快照：之后加的角色、改的内容不影响', async () => {
  const { work, ids, good } = await submitReal();
  await settings.newCharacter(work.id, '后来加的人');
  const { model, requests } = fakeModel({ value: good });
  await runBreakdowns(studio, model);
  const { input } = await studio.db
    .selectFrom('jobs')
    .select('input')
    .where('script_episode_id', '=', ids[0] ?? '')
    .executeTakeFirstOrThrow();
  const { request, paragraphs, promptVersion } = input as BreakdownInput;
  expect(requests[0]).toMatchObject(request);
  expect(requests[0]?.user).not.toContain('后来加的人');
  expect(paragraphs).toEqual((await me.readEpisode(ids[0] ?? '')).paragraphs);
  expect(promptVersion).toBe(BREAKDOWN_PROMPT_VERSION);
});

test('设了预算上限就要检查；没有填单价的不受影响', async () => {
  const { work, ids } = await submitReal();
  await me.send('POST', `/api/jobs/${(await jobOf(ids[0])).id}/cancel`);
  await settings.setBudget(work.id, 0);
  const refused = await me.trySubmit(work.id, ids);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'over_budget']);
  await chooseTextModel(me, { baseUrl: `http://${HOST}/v1`, prices: NO_PRICE });
  await me.submit(work.id, ids);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ status: 'queued', estimatedCents: 0 });
  // 不留下排队的任务，否则下一个用例会先做它。
  await me.send('POST', `/api/jobs/${job.id}/cancel`);
});

test('回答里有数据库存不了的字符，也照样存下原文、拆好', async () => {
  const { ids, good } = await submitReal();
  const value = { ...good, extra: 'a\0b\ud800' };
  await runBreakdowns(studio, fakeModel({ value, raw: 'a\0b\ud800c' }).model);
  const job = await jobOf(ids[0]);
  expect(job.status).toBe('succeeded');
  expect((await answersOf(job.id))[0]?.raw).toBe('ab\ufffdc');
});
