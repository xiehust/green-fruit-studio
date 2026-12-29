import { RECOVER_ATTEMPTS_MAX, recoverInterrupted, transitions } from '@green-fruit/jobs';
import {
  BREAKDOWN_PROMPT_VERSION,
  type BreakdownInput,
  type TextErrorCode,
  type TextModel,
  TextModelError,
  type TextRequest,
  type TextResult,
} from '@green-fruit/models';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { readSource, SAMPLE_SCRIPT, shotsOf } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { simulatedAnswer } from '../../../test/support/breakdowns.ts';
import {
  allowBreakdowns,
  rejectBreakdownsOf,
  retryNow,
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
    config: { models: modelRuntimeFromEnv({ MODEL_ALLOWED_HOSTS: HOST }) },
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
/** 漏掉第一句台词时，写给模型的说明。 */
const MISSED =
  '这一句是不是台词？第 7 段：“这么晚，还有车吗？”。先确认是不是漏了，漏了就放进 lines；确实没有人说的，才把这一段写进 notDialogue';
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
  expect(second?.user).toContain(MISSED);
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
  expect(draft.problems).toEqual([MISSED]);
  expect(draft.issues.filter((issue) => issue.code === 'possible_line')).toHaveLength(1);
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

// 原因照供应商那一步给的写，例如 HTTP 500 是供应商出错，不能说成“中断了”。
test.each<[string, Error, string]>([
  ['太久没有内容', failure('timeout'), '提示：timeout'],
  ['中途断开，或者供应商内部出错', failure('interrupted'), '提示：interrupted'],
  ['不认识的错误', new Error('socket hang up'), '中断了，可能已经花了一点钱'],
])(
  '可能已经扣费（%s）：说明原因，按预计的记账，不自动重试；由人重试',
  async (_name, error, problem) => {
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
      problem,
    });
    await runBreakdowns(studio, model);
    expect(requests).toHaveLength(1);

    await me.submit(work.id, ids);
    await runBreakdowns(studio);
    expect(await jobOf(ids[0])).toMatchObject({ status: 'succeeded' });
  },
);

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

/** 像后台进程那样存下这些回答，然后停在“拆分中”。 */
async function stopAfter(id: string, ...answers: Partial<transitions.TextAnswer>[]) {
  await transitions.startSubmitting(studio.db, id);
  for (const [index, answer] of answers.entries()) {
    await transitions.saveAnswer(studio.db, id, {
      number: index + 1,
      raw: 'raw',
      value: undefined,
      problems: [],
      failure: null,
      usage: USAGE,
      ...answer,
    });
  }
}

test('重问途中后台中断：重启后用已经存下的回答，不再请求', async () => {
  const { ids, good } = await submitReal();
  const { id, estimatedCents } = await jobOf(ids[0]);
  await stopAfter(id, { value: without(good, 1), problems: ['少了一句'] });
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

test.each(['\0坏', '\ud83d坏'])(
  '引用的台词里有数据库存不了的字符（%j）：原文、问题和花费都存下，其余的照常拆好',
  async (quote) => {
    const { ids, good } = await submitReal();
    const value = structuredClone(good) as {
      scenes: { shots: { lines: { quote: unknown }[] }[] }[];
    };
    const [line] = value.scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.lines));
    if (!line) throw new Error('没有台词');
    line.quote = quote;
    const raw = `a\0b\ud800c`;
    const { model, requests } = fakeModel({ value, raw }, { value, raw });
    await runBreakdowns(studio, model);
    // 重问时带着的说明里也没有，有的供应商会拒绝。
    expect(requests[1]?.user.split('程序核对后发现这些问题')[1]).not.toMatch(/[\0\ud83d]坏/);
    const job = await jobOf(ids[0]);
    expect(job).toMatchObject({ status: 'succeeded', costCents: 2 * CENTS });
    const answers = await answersOf(job.id);
    expect(answers.map((answer) => answer.raw)).toEqual(['ab\ufffdc', 'ab\ufffdc']);
    expect(answers[0]?.problems).toContainEqual(
      expect.stringMatching(/“\ufffd?坏”，在这一段里找不到/),
    );
    const draft = await me.latest(ids[0] ?? '');
    expect(draft.problems).toEqual(answers[0]?.problems);
    const answered = value.scenes.flatMap((scene) => scene.shots);
    expect(shotsOf(draft.content)).toHaveLength(answered.length);
  },
);

test('核对回答时程序出错：回答和花费已经存下，不重问，任务记为失败', async () => {
  const { ids } = await submitReal();
  const value = Object.defineProperty({}, 'scenes', {
    get() {
      throw new Error('没有想到的内容');
    },
  });
  const { model, requests } = fakeModel({ value, raw: '付过钱的回答' });
  await runBreakdowns(studio, model);
  expect(requests).toHaveLength(1);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({
    status: 'failed',
    costCents: CENTS,
    problem: '程序核对这次回答时出错了',
  });
  expect((await answersOf(job.id))[0]?.raw).toBe('付过钱的回答');
});

// ---- 花费逐次计算 ----

/** 预计一次的花费用 'estimate'，按用量的用 'usage'。 */
type Cost = ('usage' | 'estimate')[];
const costs = (expected: Cost, estimatedCents: number) =>
  expected.reduce((sum, one) => sum + (one === 'usage' ? CENTS : estimatedCents), 0);

test.each<[string, (good: Answer) => Reply[], Cost]>([
  [
    '收到一部分后断开，没有给用量',
    () => [failure('interrupted', { raw: '{"scenes":[', usage: null })],
    ['estimate'],
  ],
  ['合格，但没有给用量', (good) => [{ value: good, usage: null }], ['estimate']],
  [
    '第一次给了用量，第二次没有给',
    (good) => [{ value: without(good, 1) }, { value: good, usage: null }],
    ['usage', 'estimate'],
  ],
  [
    '第一次没有给用量，第二次给了',
    (good) => [{ value: without(good, 1), usage: null }, { value: good }],
    ['estimate', 'usage'],
  ],
  [
    '重问时断开，什么都没有收到',
    (good) => [{ value: without(good, 1) }, failure('interrupted')],
    ['usage', 'estimate'],
  ],
  [
    '重问时收到一部分后断开，没有给用量',
    (good) => [{ value: without(good, 1) }, failure('interrupted', { raw: '{', usage: null })],
    ['usage', 'estimate'],
  ],
  [
    '不是 JSON，也没有内容和用量，仍然算执行过',
    (good) => [failure('invalid_json'), { value: good }],
    ['estimate', 'usage'],
  ],
])('花费逐次计算：%s', async (_name, replies, expected) => {
  const { ids, good } = await submitReal();
  const { estimatedCents } = await jobOf(ids[0]);
  await runBreakdowns(studio, fakeModel(...replies(good)).model);
  const job = await jobOf(ids[0]);
  expect(job.costCents).toBe(costs(expected, estimatedCents));
  const missing = (await answersOf(job.id)).filter((answer) => answer.usage === null).length;
  const text = job.events.at(-1)?.message ?? '';
  expect(/没有给能用的用量，按预计的记/.test(text)).toBe(job.status === 'succeeded' && missing > 0);
});

test.each<[string, (good: Answer) => Partial<transitions.TextAnswer>[], object, Cost]>([
  [
    '合格的回答已经存好',
    (good) => [{ value: good }],
    { status: 'succeeded', problem: '' },
    ['usage'],
  ],
  [
    '已经问满两次',
    (good) => [
      { value: without(good, 1), problems: ['少了一句'] },
      { value: without(good, 1), problems: ['少了一句'] },
    ],
    { status: 'succeeded', problem: '' },
    ['usage', 'usage'],
  ],
  [
    '写到一半就断开了，不会再问',
    () => [{ problems: ['提示：断开'], failure: '提示：断开', usage: null }],
    { status: 'failed', problem: '提示：断开' },
    ['estimate'],
  ],
  [
    '还没有收到任何回答',
    () => [],
    { status: 'failed', problem: '中断了，可能已经花了一点钱' },
    ['estimate'],
  ],
])('存好回答之后、建拆分稿之前后台中断：%s，不多记一份', async (_name, answers, expected, cost) => {
  const { ids, good } = await submitReal();
  const { id, estimatedCents } = await jobOf(ids[0]);
  await stopAfter(id, ...answers(good));
  expect(await recoverInterrupted(studio.db)).toBe(1);
  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({ ...expected, costCents: costs(cost, estimatedCents) });
  if (job.status === 'succeeded') expect(job.events.at(-1)?.message).not.toContain('中断');
});

test('同一次回答重复保存：只存一次，用量不重复加', async () => {
  const { ids, good } = await submitReal();
  const { id } = await jobOf(ids[0]);
  await stopAfter(id, { value: good }, { number: 1, value: good });
  expect((await jobOf(ids[0])).usage).toEqual(USAGE);
  expect(await answersOf(id)).toHaveLength(1);
  await recoverInterrupted(studio.db);
  expect(await jobOf(ids[0])).toMatchObject({
    status: 'succeeded',
    costCents: CENTS,
    usage: USAGE,
  });
});

test.each([
  ['输入', { inputTokens: 3_000_000_000, outputTokens: 1, cachedInputTokens: 0 }],
  ['输出', { inputTokens: 1, outputTokens: 3_000_000_000, cachedInputTokens: 0 }],
])(
  '供应商报告的%s离谱：当作没有给，按预计的记，照常拆好，报告的是多少写进记录',
  async (_, usage) => {
    const { ids, good } = await submitReal();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runBreakdowns(
      studio,
      fakeModel({ value: without(good, 1), usage }, { value: good, usage }).model,
    );
    const job = await jobOf(ids[0]);
    expect(job).toMatchObject({ status: 'succeeded', usage: null });
    expect(job.costCents).toBeGreaterThan(0);
    // 两次都按预计的记，和占用的一样多，不会更离谱。
    expect(job.costCents).toBe(2 * job.estimatedCents);
    expect(job.events.filter(({ message }) => message.includes('3000000000'))).toHaveLength(2);
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  },
);

test('有一个中断的任务处理不了：记下日志，其余的照常处理', async () => {
  const { ids, good } = await submitReal(SCRIPTS.多集);
  const jobs = [];
  for (const id of ids) jobs.push(await jobOf(id));
  const [broken] = jobs;
  await rejectBreakdownsOf(studio, broken?.id ?? '');
  for (const { id } of jobs) await stopAfter(id, { value: good });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await recoverInterrupted(studio.db)).toBe(ids.length - 1);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining(broken?.id ?? ''), expect.anything());
  logged.mockRestore();
  const statuses = [];
  for (const id of ids) statuses.push((await jobOf(id)).status);
  expect(statuses).toEqual(['submitting', 'succeeded', 'succeeded']);
  await allowBreakdowns(studio);
  // 还没有到再试的时间。
  expect(await recoverInterrupted(studio.db)).toBe(0);
  await retryNow(studio, broken?.id ?? '');
  expect(await recoverInterrupted(studio.db)).toBe(1);
  expect((await jobOf(ids[0])).status).toBe('succeeded');
});

test('一直处理不了的拆分任务：试满次数就标为失败，按预计记账，回答还在，可以重新拆', async () => {
  const { work, ids, good } = await submitReal();
  const { id, estimatedCents } = await jobOf(ids[0]);
  await rejectBreakdownsOf(studio, id);
  await stopAfter(id, { value: good, raw: '付过钱的回答' });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  for (let attempt = 1; attempt <= RECOVER_ATTEMPTS_MAX; attempt += 1) {
    expect([attempt, (await jobOf(ids[0])).status]).toEqual([attempt, 'submitting']);
    expect((await me.trySubmit(work.id, ids)).statusCode).toBe(409);
    await recoverInterrupted(studio.db);
    // 没有到时间的不算一次，所以至少要过两分钟。
    await recoverInterrupted(studio.db);
    await retryNow(studio, id);
  }
  // 第一次和放弃时各记一次，中间不重复。
  expect(logged).toHaveBeenCalledTimes(2);
  logged.mockRestore();

  const job = await jobOf(ids[0]);
  expect(job).toMatchObject({
    status: 'failed',
    costState: 'settled',
    costCents: estimatedCents,
    problem: expect.stringMatching(/试了 20 次.*花费按预计的记.*可以重新拆/),
  });
  expect(job.events.at(-1)?.message).toContain('花费按预计的记');
  expect((await answersOf(id)).map((answer) => answer.raw)).toEqual(['付过钱的回答']);

  await me.submit(work.id, ids);
  await runBreakdowns(studio, fakeModel({ value: good }).model);
  expect((await jobOf(ids[0])).status).toBe('succeeded');
  await allowBreakdowns(studio);
});

test('报价分开写明大约要多少、最多可能要多少：最多的把重问也算进去', async () => {
  const { work, ids } = await submitReal();
  const [episode] = (await me.readScripts(work.id)).scripts[0]?.episodes ?? [];
  const { estimatedCents } = await jobOf(ids[0]);
  expect(episode?.estimatedCents).toBe(estimatedCents);
  expect(episode?.maxCents).toBeGreaterThan(2 * estimatedCents);
  expect(await me.readEpisode(ids[0] ?? '')).toMatchObject({ maxCents: episode?.maxCents });
  await me.send('POST', `/api/jobs/${(await jobOf(ids[0])).id}/cancel`);
});
