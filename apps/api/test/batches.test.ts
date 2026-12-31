import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  BatchCancellation,
  BatchOptions,
  BatchProgress,
  BatchQuote,
  BatchScope,
  Provider,
  Shot,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { countQueries } from '../../../test/support/count-queries.ts';
import { createManyWorks } from '../../../test/support/many-works.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { quoteChanged, submitOnce } from '../src/submission.ts';
import { completeJobs, settingsClient } from './support.ts';

/** 只测报价、提交和取消，不启动后台进程，所以任务都停在排队中。 */
const KEY = 'sk-sand-very-secret-7f3a';
let fake: SandAi;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY: 'ab'.repeat(32) });
  studio = await startStudio({ config: { models } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

type Options = Omit<BatchOptions, 'scope'>;
const readQuote = async (scope: BatchScope, options: Options = {}): Promise<BatchQuote> => {
  const response = await me.send('POST', '/api/batches/quote', { body: { scope, ...options } });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
};
const trySubmit = (
  scope: BatchScope,
  { fingerprint }: Pick<BatchQuote, 'fingerprint'>,
  options: Options = {},
  requestId: string = crypto.randomUUID(),
) => me.send('POST', '/api/batches', { body: { scope, ...options, fingerprint, requestId } });
async function submit(...args: Parameters<typeof trySubmit>): Promise<BatchProgress> {
  const response = await trySubmit(...args);
  expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
  return response.json();
}
const jobCount = async () => (await studio.db.selectFrom('jobs').select('id').execute()).length;

/** 一场里几个可以生成的镜头，写明各自的台词。 */
async function newScene(texts: string[][], budgetCents: number | null = 100_000) {
  const [first = [], ...others] = texts;
  const story = await me.newReadyShot({ texts: first, budgetCents });
  const { character, look, scene } = story;
  const shots = [story.shot];
  for (const own of others) {
    shots.push(
      await me.saveShot(await me.newShot(scene.id), {
        cast: [{ characterId: character.id, lookId: look.id }],
        action: '抬头',
        lines: own.map((text) => ({
          id: crypto.randomUUID(),
          characterId: character.id,
          text,
          tone: '',
          offscreen: false,
        })),
      }),
    );
  }
  return { ...story, shots, scope: { kind: 'scene', id: scene.id } satisfies BatchScope };
}
const numbersOf = (list: { shots: { number: number }[] }[]) =>
  list.map(({ shots }) => shots.map(({ number }) => number));
const pickModel = (shot: Shot, videoModel: string) =>
  me.post(`/api/segments/${shot.segment.id}/video-model`, { videoModel, replaces: null });
const addKey = () =>
  me.post<Provider>('/api/providers', {
    requestId: crypto.randomUUID(),
    name: 'Sand.ai',
    protocol: 'sand_ai',
    auth: 'bearer',
    key: KEY,
  });

test('逐段写明做什么、多少钱；缺配音的这一次只做配音；不能做的写明原因和去哪里', async () => {
  const { scene, episode, scope, look } = await newScene([[], ['这么晚，还有车吗？', '有。']]);
  const empty = await me.newShot(scene.id);
  const other = await me.newLook(look.character?.id ?? '', '湿外套');
  const waiting = await me.newShot(scene.id);
  await me.saveShot(waiting, {
    cast: [{ characterId: look.character?.id, lookId: other.id }],
    action: '转身',
  });

  const quote = await readQuote(scope, { candidates: 2 });
  expect(quote.items).toMatchObject([
    {
      shots: [{ number: 1 }],
      sceneLabel: '第 1 场 · 旧站台 · 雨夜',
      included: true,
      speech: null,
      videoLater: false,
      cents: 500,
      video: { cents: 250, candidates: 2, seconds: 5, images: 4, imageCents: 0, simulated: true },
    },
    { shots: [{ number: 2 }], speech: { lines: 2, cents: 2 }, video: null, videoLater: true },
  ]);
  expect(quote.blocked).toEqual([
    expect.objectContaining({
      shots: [{ id: empty.id, number: 3 }],
      reasons: [
        {
          text: '镜头 3 的动作和台词都是空的，请至少写一样',
          place: { kind: 'shot', id: null },
          shotId: empty.id,
        },
      ],
    }),
    expect.objectContaining({
      shots: [{ id: waiting.id, number: 4 }],
      reasons: [
        {
          text: '造型“阿栀·湿外套”还没有定稿',
          place: { kind: 'look', id: other.id },
          shotId: waiting.id,
        },
      ],
    }),
  ]);
  expect(quote.simulated).toEqual({
    jobs: 4,
    speechCents: 2,
    videoCents: 500,
    imageCents: 0,
    cents: 502,
    leftCents: 100_000 - 502,
  });
  expect(quote.real).toMatchObject({ jobs: 0, cents: 0, leftCents: 100_000 });
  // 整集和这一场里的内容一样。
  const whole = await readQuote({ kind: 'episode', id: episode.id }, { candidates: 2 });
  expect(whole.fingerprint).toBe(quote.fingerprint);
});

test('一次提交全部任务；重复的请求返回第一次的结果，内容已经改过也一样', async () => {
  const { shots, scope } = await newScene([[], [], ['好。']]);
  const quote = await readQuote(scope, { candidates: 3 });
  const requestId = crypto.randomUUID();
  const send = () => trySubmit(scope, quote, { candidates: 3 }, requestId);
  const together = await Promise.all([send(), send(), send()]);
  await me.saveShot(shots[0] as Shot, { action: '转身' });
  for (const response of [...together, await send()]) {
    expect([200, 201]).toContain(response.statusCode);
    expect(response.json()).toMatchObject({ requestId, jobs: 7, speech: 1, video: 6, queued: 7 });
  }
  expect(await jobCount()).toBe(7);
  const { budget, candidates } = await me.shotJobs(shots[0]?.id ?? '');
  expect(candidates).toEqual([]);
  expect(budget.spending.simulated.reservedCents).toBe(quote.simulated.cents);
  // 先配音，再每段出一个，然后才是第二个。
  const order = await studio.db
    .selectFrom('jobs')
    .select(['kind', 'shot_number'])
    .orderBy('id')
    .execute();
  expect(order.map(({ kind, shot_number }) => `${kind}${shot_number}`)).toEqual([
    'speech3',
    'video1',
    'video2',
    'video1',
    'video2',
    'video1',
    'video2',
  ]);
  // 没收到回答时，靠它认出其实成功了。
  expect((await readQuote(scope)).recent).toEqual([{ requestId }]);
});

test('同一个编号几乎同时到两次：第一次在第二次报价之前写完，也返回第一次的结果', async () => {
  const { scope } = await newScene([[]]);
  const requestId = crypto.randomUUID();
  // 第二次已经查过“没有交过”，报价之前第一次才写完，所以对不上指纹。
  const isNew = await submitOnce(studio.db, requestId, async () => {
    await submit(scope, await readQuote(scope), {}, requestId);
    throw quoteChanged();
  });
  expect(isNew).toBe(false);
  // 真的没有交过的，照样说清楚。
  const refused = submitOnce(studio.db, crypto.randomUUID(), async () => {
    throw quoteChanged();
  });
  await expect(refused).rejects.toMatchObject({ code: 'quote_changed' });
  expect(await jobCount()).toBe(1);
});

test('两个窗口各交一次，只有一份；旧的报价都不能再用，做完、失败之后也一样', async () => {
  const { scope } = await newScene([[], ['好。'], []]);
  const quote = await readQuote(scope);
  const responses = await Promise.all([1, 2, 3, 4].map(() => trySubmit(scope, quote)));
  expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409, 409, 409]);
  expect(await jobCount()).toBe(3);

  const again = await readQuote(scope);
  expect(again.items).toEqual([]);
  expect(again.fingerprint).toBeNull();
  expect(again.blocked.map(({ reasons }) => reasons.map(({ text }) => text))).toEqual([
    ['正在生成视频'],
    ['镜头 2 有 1 句台词正在配音'],
    ['正在生成视频'],
  ]);
  await studio.db
    .updateTable('jobs')
    .set({ status: 'failed', cost_cents: 0, cost_state: 'released' })
    .execute();
  expect((await trySubmit(scope, quote)).json().error).toBe('quote_changed');
  expect((await readQuote(scope)).items).toHaveLength(3);
});

test('超过预算时一个都不提交，写明差多少；没有设上限也不能提交', async () => {
  const { scope } = await newScene([[], [], ['好。']], 400);
  const quote = await readQuote(scope);
  expect(quote.simulated).toMatchObject({ cents: 501, leftCents: -101 });
  const refused = await trySubmit(scope, quote);
  expect(refused.json()).toMatchObject({
    error: 'over_budget',
    message: expect.stringContaining('还差 1.01 元'),
  });
  const unset = await newScene([[]], null);
  const free = await readQuote(unset.scope);
  expect(free.simulated.leftCents).toBeNull();
  expect((await trySubmit(unset.scope, free)).json().error).toBe('no_budget');
  expect(await jobCount()).toBe(0);
});

test('看过报价之后，内容、选项或勾选变了就不提交', async () => {
  const { shots, scope } = await newScene([[], []]);
  const [first, second] = shots as [Shot, Shot];
  const quote = await readQuote(scope);
  for (const options of [
    { candidates: 2 },
    { exclude: [first.segment.id] },
    { videoModel: 'simulated:magi-2' },
  ]) {
    expect((await trySubmit(scope, quote, options)).json().error).toBe('quote_changed');
  }
  await me.saveShot(second, { action: '转身' });
  expect((await trySubmit(scope, quote)).json().error).toBe('quote_changed');
  expect(await jobCount()).toBe(0);

  const exclude = [first.segment.id];
  const less = await readQuote(scope, { exclude });
  expect(less.items.map(({ included }) => included)).toEqual([false, true]);
  expect(less.simulated).toMatchObject({ jobs: 1, cents: 250 });
  // 勾掉的改了不影响。
  await me.saveShot(first, { action: '坐下' });
  expect(await submit(scope, less, { exclude })).toMatchObject({ jobs: 1, video: 1 });
  expect((await me.shotJobs(first.id)).jobs).toEqual([]);
});

test('正好在改其中一个镜头时提交一批：等它改完再看，一个都不提交', async () => {
  const { shots, scope } = await newScene([[], [], []]);
  const [, second] = shots as [Shot, Shot, Shot];
  const quote = await readQuote(scope);
  const [saved, late] = await slowly(studio.pool, 'update of action on shots', () =>
    overlap(
      () => me.trySaveShot(second, { action: '低头' }),
      () => trySubmit(scope, quote),
    ),
  );
  expect([saved.statusCode, late.statusCode, late.json().error]).toEqual([
    200,
    409,
    'quote_changed',
  ]);
  expect(await jobCount()).toBe(0);
  await submit(scope, await readQuote(scope));
  expect(await jobCount()).toBe(3);
});

test('这一次统一换模型和方式，不改各段自己的选择', async () => {
  const { shots, scope } = await newScene([[], []]);
  const [first] = shots as [Shot];
  await pickModel(first, 'simulated:magi-2');
  expect(
    (await readQuote(scope)).items.map(({ video }) => [video?.modelLabel, video?.mode]),
  ).toEqual([
    ['模拟 MAGI-2', 'batch'],
    ['模拟 MiniMax H3', 'realtime'],
  ]);
  const options = { videoModel: 'simulated:magi-2', mode: 'realtime' } as const;
  const quote = await readQuote(scope, options);
  expect(quote.items.map(({ cents }) => cents)).toEqual([250, 250]);
  await submit(scope, quote, options);
  const jobs = await studio.db.selectFrom('jobs').select(['model', 'video_mode']).execute();
  expect(jobs).toEqual([1, 2].map(() => ({ model: 'magi-2', video_mode: 'realtime' })));
  expect((await me.readShot(shots[1]?.id ?? '')).segment.videoModel).toBeNull();
  const unknown = await me.send('POST', '/api/batches/quote', {
    body: { scope, videoModel: 'nonsense' },
  });
  expect(unknown.statusCode).toBe(400);
});

test('两个人同场时 H3 的参考图超过免费的张数，写明其中图片多少钱', async () => {
  const { work, shots, scope, character, look } = await newScene([[]]);
  const second = await me.newCharacter(work.id, '陆沉');
  const own = await me.approve(await me.readyLook(second.id));
  await me.saveShot(shots[0] as Shot, {
    cast: [
      { characterId: character.id, lookId: look.id },
      { characterId: second.id, lookId: own.id },
    ],
    action: '对视',
  });
  const { items, simulated } = await readQuote(scope, { candidates: 3 });
  expect(items[0]?.video).toMatchObject({
    images: 7,
    lengthCents: 250,
    imageCents: 40,
    cents: 290,
  });
  expect(simulated).toMatchObject({ imageCents: 120, videoCents: 870 });
});

test('MAGI-2.5 带着白模时，一批里也写明白模另加多少钱', async () => {
  await addKey();
  const { shots, scope } = await newScene([[], []]);
  await me.post(`/api/segments/${shots[0]?.segment.id}/previz`, {
    requestId: crypto.randomUUID(),
    code: "camera(1, { look: [0, 1, 0] })\nbeat([0, 2], '起风')",
    replaces: null,
  });
  const { items, real } = await readQuote(scope, { videoModel: 'magi-2-5', candidates: 2 });
  expect(items.map(({ video }) => video)).toMatchObject([
    { mode: 'batch', lengthCents: 150, previzCents: 90, imageCents: 0, cents: 240 },
    { mode: 'batch', lengthCents: 150, previzCents: 0, imageCents: 0, cents: 150 },
  ]);
  expect(real).toMatchObject({ cents: 780, imageCents: 0 });
});

test('已经有候选的不再做；可能过期的只提醒，选了才再做一个', async () => {
  const { shots, scope } = await newScene([[], ['好。']]);
  const [first, second] = shots as [Shot, Shot];
  await submit(scope, await readQuote(scope));
  await completeJobs(studio);
  // 配音好了，要再看一次报价，不会自动接着做。
  const next = await readQuote(scope);
  expect(next).toMatchObject({ done: 1, items: [{ shots: [{ number: 2 }], speech: null }] });
  await submit(scope, next);
  await completeJobs(studio);
  expect(await readQuote(scope)).toMatchObject({ done: 2, items: [], blocked: [], expired: 0 });

  await me.saveShot(first, { action: '转身离开' });
  const [line] = second.lines;
  await me.saveShot(second, { lines: [{ ...line, text: '不好。' }] });
  const before = await readQuote(scope);
  expect(before).toMatchObject({ expired: 2, items: [], done: 0 });
  expect(before.blocked).toMatchObject([
    { shots: [{ number: 2 }], reasons: [{ text: expect.stringContaining('可能过期') }] },
  ]);
  const remake = await readQuote(scope, { remakeExpired: true });
  expect(remake).toMatchObject({
    expired: 0,
    blocked: [],
    items: [{ video: { remake: true } }, { speech: { lines: 1 }, videoLater: true }],
  });
});

test('自己上传的录音不动，过期了也只提醒', async () => {
  const { shots, scope } = await newScene([['好。', '走吧。']]);
  const [shot] = shots as [Shot];
  const { lines } = await me.shotJobs(shot.id);
  const query = new URLSearchParams({
    requestId: crypto.randomUUID(),
    fingerprint: lines[0]?.fingerprint ?? '',
  });
  const uploaded = await me.send('POST', `/api/lines/${lines[0]?.lineId}/recordings?${query}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(uploaded.statusCode).toBe(204);
  expect((await readQuote(scope)).items).toMatchObject([{ speech: { lines: 1 } }]);
  const [first, second] = shot.lines;
  await me.saveShot(shot, { lines: [{ ...first, text: '不好。' }, second] });
  const { items, blocked } = await readQuote(scope, { remakeExpired: true });
  expect(items).toMatchObject([{ speech: { lines: 1 } }]);
  expect(blocked[0]?.reasons).toEqual([
    {
      text: expect.stringContaining('自己的录音'),
      place: { kind: 'speech', id: null },
      shotId: shot.id,
    },
  ]);
});

test('模拟和真实的分开算，预算也各算各的；写明多久交得完', async () => {
  await addKey();
  const { shots, scope } = await newScene([[], [], ['好。']], 300);
  const [first] = shots as [Shot];
  await pickModel(first, 'magi-2');
  const quote = await readQuote(scope, { exclude: [shots[2]?.segment.id ?? ''] });
  expect(quote.simulated).toMatchObject({ jobs: 1, cents: 250, leftCents: 50 });
  expect(quote.real).toMatchObject({ jobs: 1, cents: 150, leftCents: 150 });
  expect(quote.submitMinutes).toBe(1);
  // 模拟的够、真实的不够，也是一个都不提交。
  const more = { candidates: 3, exclude: shots.slice(1).map(({ segment }) => segment.id) };
  const over = await trySubmit(scope, await readQuote(scope, more), more);
  expect(over.json().message).toBe(
    '超过预算，没有提交：预算上限 3.00 元，已用和占用 0.00 元，这次要 4.50 元，还差 1.50 元',
  );
  const progress = await submit(scope, quote, { exclude: [shots[2]?.segment.id ?? ''] });
  expect(progress).toMatchObject({ jobs: 2, simulated: false, costCents: 400 });
  const rows = await studio.db.selectFrom('jobs').select(['simulated', 'provider_id']).execute();
  for (const row of rows) expect(row.provider_id === null).toBe(row.simulated);
});

test('真实的模型没有密钥时不能做，写明去“模型”页；用模拟的配音出真实视频时提醒', async () => {
  const { id } = await addKey();
  const { shots, scope } = await newScene([['好。']]);
  await pickModel(shots[0] as Shot, 'magi-2');
  await me.speak(shots[0]?.id ?? '');
  await completeJobs(studio);
  expect((await readQuote(scope)).items[0]?.warnings).toEqual([
    { text: expect.stringContaining('模拟的提示音'), speechShotId: null },
  ]);
  expect((await me.send('DELETE', `/api/providers/${id}`)).statusCode).toBe(204);
  expect((await readQuote(scope)).blocked[0]?.reasons).toMatchObject([
    { text: expect.stringContaining('没有密钥'), place: { kind: 'models', id: null } },
  ]);
});

test('取消一批：只取消还在排队的，写明几个已经交了；重复取消没有关系', async () => {
  const { shots, scope } = await newScene([[], [], []]);
  const { requestId } = await submit(scope, await readQuote(scope));
  const { jobs } = await me.shotJobs(shots[0]?.id ?? '');
  await studio.db
    .updateTable('jobs')
    .set({ status: 'submitted', provider_job_id: 'sent' })
    .where('id', '=', jobs[0]?.id ?? '')
    .execute();
  expect((await readQuote(scope)).queued).toMatchObject([{ requestId, queued: 2, submitted: 1 }]);
  const cancel = () => me.post<BatchCancellation>(`/api/batches/${requestId}/cancel`);
  expect(await cancel()).toMatchObject({
    cancelled: 2,
    submitted: 1,
    progress: { queued: 0, cancelled: 2, costCents: 250 },
  });
  expect(await cancel()).toMatchObject({ cancelled: 0, submitted: 1 });
  expect((await readQuote(scope)).queued).toEqual([]);
  const missing = await me.send('POST', `/api/batches/${crypto.randomUUID()}/cancel`);
  expect(missing.statusCode).toBe(404);
});

test('范围不对时说清楚：段已经不在、跨了作品、没有这一场；空的场没有要做的', async () => {
  const one = await newScene([[]]);
  const other = await newScene([[]]);
  const statusOf = async (scope: object) =>
    (await me.send('POST', '/api/batches/quote', { body: { scope } })).statusCode;
  const ids = [one, other].map(({ shot }) => shot.segment.id);
  expect(await statusOf({ kind: 'segments', ids })).toBe(400);
  expect(await statusOf({ kind: 'segments', ids: [crypto.randomUUID()] })).toBe(404);
  expect(await statusOf({ kind: 'scene', id: crypto.randomUUID() })).toBe(404);
  expect(await statusOf({ kind: 'segments', ids: [] })).toBe(400);
  const empty = await me.newScene(one.episode.id, one.location.id);
  const quote = await readQuote({ kind: 'scene', id: empty.id });
  expect(quote).toMatchObject({ items: [], blocked: [], done: 0, fingerprint: null });
  const picked = await readQuote({ kind: 'segments', ids: ids.slice(0, 1) });
  expect(numbersOf(picked.items)).toEqual([[1]]);
});

test('镜头再多，报价的查询次数也一样；60 个镜头也很快', async () => {
  await createManyWorks(studio.db, { works: 1, episodes: 1, shots: 60 });
  const segments = await studio.db.selectFrom('segments').select('id').limit(2).execute();
  const { id } = await studio.db.selectFrom('episodes').select('id').executeTakeFirstOrThrow();
  const measure = async (scope: BatchScope) => {
    let quote: BatchQuote | undefined;
    const start = performance.now();
    const queries = await countQueries(async () => {
      quote = await readQuote(scope, { remakeExpired: true });
    });
    return { queries, ms: performance.now() - start, done: quote?.done };
  };
  const few = await measure({ kind: 'segments', ids: segments.map((segment) => segment.id) });
  const many = await measure({ kind: 'episode', id });
  expect([few.done, many.done]).toEqual([2, 60]);
  expect(many.queries).toBe(few.queries);
  expect(many.ms).toBeLessThan(1500);
});

test('怎么换选项，各段的指纹都不变；别处的改动会影响能不能做、多少钱时才变', async () => {
  await addKey();
  const { scene, shots, scope } = await newScene([[], ['这么晚，还有车吗？'], [], []]);
  const [first, spoken, stuck, made] = shots as [Shot, Shot, Shot, Shot];
  await pickModel(first, 'magi-2');
  // 第 3 个做不了：MAGI-2 只能要整数秒。第 4 个有候选，又改过，可能过期。
  await pickModel(stuck, 'magi-2');
  await me.saveShot(stuck, { durationMs: 7500 });
  const only: BatchScope = { kind: 'segments', ids: [made.segment.id] };
  await submit(only, await readQuote(only));
  await completeJobs(studio);
  await me.saveShot(made, { action: '低头' });

  const read = async (options: Options = {}) =>
    new Map((await readQuote(scope, options)).basis.map((one) => [one.segmentId, one]));
  let before = await read();
  expect(before.size).toBe(4);
  const flags = [true, false];
  for (const speech of flags) {
    for (const video of flags) {
      for (const remakeExpired of flags) {
        for (const videoModel of [
          null,
          'magi-2',
          'magi-2-5',
          'simulated:magi-2',
          'simulated:MiniMax-H3',
        ]) {
          for (const mode of [null, 'batch', 'realtime'] as const) {
            const exclude = speech ? [] : [spoken.segment.id];
            const candidates = video ? 1 : 3;
            const options = { speech, video, remakeExpired, videoModel, mode, exclude, candidates };
            expect([options, await read(options)]).toEqual([options, before]);
          }
        }
      }
    }
  }

  /** 别处改过之后，哪几段的指纹变了。 */
  const changedBy = async (change: () => Promise<unknown>) => {
    await change();
    const now = await read({ speech: false, mode: 'realtime' });
    const changed = [...now].filter(([id, one]) => before.get(id)?.fingerprint !== one.fingerprint);
    before = now;
    return changed.map(([, { shots: own }]) => own[0]?.number);
  };
  const latest = async (shot: Shot): Promise<Shot> =>
    (await me.send('GET', `/api/shots/${shot.id}`)).json();
  const save = async (shot: Shot, changes: object) => me.saveShot(await latest(shot), changes);
  expect(await changedBy(() => save(first, { action: '只改几个字' }))).toEqual([]);
  expect(await changedBy(() => save(first, { durationMs: 6000 }))).toEqual([1]);
  expect(await changedBy(() => save(stuck, { durationMs: 20_000 }))).toEqual([3]);
  expect(await changedBy(() => me.newShot(scene.id))).toEqual([5]);
});

/** 给一句台词上传录音。 */
async function record({ id }: Shot, index: number, seconds?: number) {
  const line = (await me.shotJobs(id)).lines[index];
  if (!line) throw new Error('没有台词');
  const query = new URLSearchParams({
    requestId: crypto.randomUUID(),
    fingerprint: line.fingerprint,
  });
  const response = await me.send('POST', `/api/lines/${line.lineId}/recordings?${query}`, {
    body: await makeRecording({ seconds }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(response.statusCode, response.body).toBe(204);
}

test('自部署 H3：没有台词的镜头，单个和补齐都写明做出来没有声音和环境声；有录音的、别的模型不提', async () => {
  for (const [name, protocol] of [
    ['我的机器', 'self_hosted_magi'],
    ['H3', 'self_hosted_h3'],
  ]) {
    await me.post('/api/providers', {
      ...{ requestId: crypto.randomUUID(), name, protocol },
      ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
    });
  }
  const { shots, scope } = await newScene([[], ['第一句。']]);
  const [silent, spoken] = shots as [Shot, Shot];
  for (const shot of shots) await pickModel(shot, 'self-hosted-fasth3');
  await record(spoken, 0);
  const said = async () => ({
    single: (await me.preview(silent)).notes.filter((note) => note.includes('环境声')),
    batch: (await readQuote(scope)).items.map(({ warnings }) => warnings),
    spoken: (await me.preview(spoken)).notes.filter((note) => note.includes('环境声')),
  });
  const note =
    '没有台词，做出来的视频没有声音，雨声、脚步声这样的环境声也没有。要拍出声音，还差：镜头 1 还没有英文的拍摄说明';
  expect(await said()).toEqual({
    single: [note],
    batch: [[{ text: note, speechShotId: null }], []],
    spoken: [],
  });
  // 英文写齐了，改成写明会有声音。
  const { action, cameraPosition, lens, composition, eyeline, focus } = silent;
  const source = { action, cameraPosition, lens, composition, eyeline, focus };
  await me.saveShot(await me.readShot(silent.id), {
    english: {
      ...{ text: 'The lamp flickers.', sound: 'a low electric hum' },
      source: { ...source, time: silent.scene.time, blocking: silent.segment.blocking },
    },
  });
  const heard = expect.stringContaining('会照英文的拍摄说明拍出动作声和环境声');
  expect(await said()).toEqual({
    ...{ single: [heard], batch: [[{ text: heard, speechShotId: null }], []] },
    spoken: [],
  });
  // 早先写的英文没有记运镜，改了也照旧用；记了的，改了就要重写。
  const { english } = await me.saveShot(await me.readShot(silent.id), { cameraMove: 'push_in' });
  expect((await said()).single).toEqual([heard]);
  const known = { ...english?.source, size: '', cameraMove: 'push_in' };
  await me.saveShot(await me.readShot(silent.id), { english: { ...english, source: known } });
  expect((await said()).single).toEqual([heard]);
  await me.saveShot(await me.readShot(silent.id), { cameraMove: 'pan_left' });
  expect((await said()).single).toEqual([
    expect.stringContaining('镜头 1 的运镜改过，英文的拍摄说明对不上了'),
  ]);
  await me.post(`/api/segments/${silent.segment.id}/video-model`, {
    ...{ videoModel: 'self-hosted-magi-2', replaces: 'self-hosted-fasth3' },
  });
  expect(await said()).toEqual({ single: [], batch: [[], []], spoken: [] });
});

test('自己部署的：真录音和提示音混在一段时，单个和补齐都写明哪一句没有录音、去哪里补；补齐就不提', async () => {
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { shots, scope } = await newScene([['第一句。', '第二句。']]);
  const [shot] = shots as [Shot];
  await pickModel(shot, 'self-hosted-magi-2');
  await me.speak(shot.id);
  await completeJobs(studio);
  const warningsOf = async () => (await readQuote(scope)).items[0]?.warnings;

  // 一句录音都没有：没有录音会被丢掉，只说由模型自己念。
  expect((await me.preview(shot)).unrecorded).toEqual([]);
  expect(await warningsOf()).toEqual([
    { text: expect.stringContaining('台词由它自己念'), speechShotId: null },
  ]);

  await record(shot, 0);
  const mixed = await me.preview(shot);
  expect(mixed.unrecorded).toEqual([{ shotId: shot.id, shotNumber: 1, text: '第二句。' }]);
  expect(mixed.request?.materials.some(({ kind }) => kind === 'audio')).toBe(false);
  expect(mixed.notes.join()).not.toContain('台词由它自己念');
  const [warning, ...others] = (await warningsOf()) ?? [];
  expect(others).toEqual([]);
  expect(warning?.speechShotId).toBe(shot.id);
  expect(warning?.text).toMatch(/镜头 1 的“第二句。”没有真的声音.*全部由模型自己念/);

  await record(shot, 1);
  expect(await me.preview(shot)).toMatchObject({
    unrecorded: [],
    request: { materials: expect.arrayContaining([expect.objectContaining({ locked: true })]) },
  });
  expect(await warningsOf()).toEqual([]);
});

test('录音推迟之后装不下的，补齐里也提醒改成几秒；改长了就不提', async () => {
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { shots, scope } = await newScene([['末班车，还有七分钟。']]);
  const [shot] = shots as [Shot];
  await pickModel(shot, 'self-hosted-magi-2');
  // 0.3 + 4.4 + 0.2 秒，5 秒的镜头正好装得下，推迟 1 秒左右就不行。
  await record(shot, 0, 4.4);
  const warningsOf = async () => (await readQuote(scope)).items[0]?.warnings;
  expect(await warningsOf()).toEqual([
    { text: expect.stringMatching(/晚 1 秒左右才开口.*建议把时长改成 6/), speechShotId: null },
  ]);
  await me.saveShot(await me.readShot(shot.id), { durationMs: 6000 });
  expect(await warningsOf()).toEqual([]);
});

test('一批算不算不收钱，看用的模型：官方的全部取消之后是 0，也不是不收钱', async () => {
  await addKey();
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { scope } = await newScene([[]]);
  for (const [videoModel, free] of [
    ['magi-2', false],
    ['self-hosted-magi-2', true],
    ['simulated:magi-2', false],
  ] as const) {
    const { requestId } = await submit(scope, await readQuote(scope, { videoModel }), {
      videoModel,
    });
    const { cancelled, progress } = await me.post<BatchCancellation>(
      `/api/batches/${requestId}/cancel`,
    );
    expect(cancelled).toBe(1);
    expect(progress).toMatchObject({ costCents: 0, free });
  }
});

test('这一段在自己的机器上还没有结果，再用官方的：写明不会两份都扣费', async () => {
  await addKey();
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { shots } = await newScene([[]]);
  const [shot] = shots as [Shot];
  await pickModel(shot, 'self-hosted-magi-2');
  await me.submitVideo(shot);
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: 'self-hosted-magi-2',
  });
  const read = async () => (await me.preview(shot)).pending;
  expect(await read()).toMatchObject({ count: 1, free: { count: 1, paid: 0 } });
  await me.submitVideo(await me.readShot(shot.id));
  expect(await read()).toMatchObject({ count: 2, free: { count: 1, paid: 0 } });
});
