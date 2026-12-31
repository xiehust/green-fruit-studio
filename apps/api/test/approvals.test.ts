import { transitions } from '@green-fruit/jobs';
import type { VideoInput } from '@green-fruit/models';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  AgentOverview,
  Approval,
  ApprovalDetails,
  ApprovalList,
  Home,
  Provider,
  Shot,
  Work,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { chooseImages, imageClient } from '../../../test/support/image-settings.ts';
import { addOldBedrock, OLD_BILL, OLD_LABELS } from '../../../test/support/old-bedrock.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { callAs } from '../src/agent/gate.ts';
import { change, settingsClient } from './support.ts';

/** 不启动后台，所以提交了的都停在排队中，一共占了多少钱看得清清楚楚。 */
vi.setConfig({ testTimeout: 60_000 });
const KEY = 'sk-sand-very-secret-7f3a';
const WORDS = { owner_words: '用真的做，花多少我来批' };
let fake: SandAi;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let ownerId: string;
let agent: AgentClient;

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY: 'ab'.repeat(32) });
  studio = await startStudio({ config: { models } });
  const owner = await studio.signedIn('owner', 'admin');
  ownerId = owner.account.id;
  me = settingsClient(owner);
  await me.post<Provider>('/api/providers', {
    requestId: crypto.randomUUID(),
    name: 'Sand.ai',
    protocol: 'sand_ai',
    auth: 'bearer',
    key: KEY,
  });
  agent = await connectAgent(studio);
});
afterEach(() => studio.stop());

const REAL = { videoModel: 'magi-2', mode: 'realtime' } as const;
const scopeOf = (...shots: Shot[]) => ({
  scope: { kind: 'segments', ids: shots.map(({ segment }) => segment.id) },
});
/** 请 agent 提一份：这几个镜头用真的模型做。 */
async function propose(shots: Shot[], options: object = {}) {
  const said = await agent.use('generate', { ...scopeOf(...shots), ...REAL, ...options, ...WORDS });
  return { said, id: said.data.approvalId as string };
}
const read = async (id: string): Promise<Approval> =>
  (await me.send('GET', `/api/approvals/${id}`)).json();
const tryApprove = async (id: string, fingerprint?: string) =>
  me.send('POST', `/api/approvals/${id}/approve`, {
    body: { fingerprint: fingerprint ?? (await read(id)).fingerprint },
  });
async function approve(id: string): Promise<Approval> {
  const response = await tryApprove(id);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}
const decline = (id: string, reason = '') =>
  me.send('POST', `/api/approvals/${id}/decline`, { body: { reason } });
/** 全部真实任务一共占了多少分，几个。 */
async function spent() {
  const jobs = await studio.db
    .selectFrom('jobs')
    .select('cost_cents')
    .where('simulated', '=', false)
    .execute();
  return { jobs: jobs.length, cents: jobs.reduce((sum, job) => sum + job.cost_cents, 0) };
}
const NOTHING = { jobs: 0, cents: 0 };
/** 同一场里再加一个可以做的镜头。 */
const addShot = async ({ scene, shot }: Awaited<ReturnType<typeof me.newReadyShot>>) =>
  me.saveShot(await me.newShot(scene.id), { cast: shot.cast, action: '转身' });

test('提一份，主人批准，一起提交；没有批准之前什么都没有花', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const { said, id } = await propose([story.shot, second], { candidates: 2 });
  expect(said.text).toContain(`http://127.0.0.1:4100/approvals/${id}`);
  expect(said.text).toContain('做 4 个视频，一共 10.00 元，真的花钱');
  expect(await spent()).toEqual(NOTHING);

  const seen = await read(id);
  expect(seen).toMatchObject({
    status: 'pending',
    agent: 'Claude Code',
    quote: WORDS.owner_words,
    cents: 1000,
    limitCents: 100_000,
    leftCents: 99_000,
    changes: [],
    items: [
      { name: '镜头 1', simulated: false, free: false, cents: 500 },
      { name: '镜头 2', how: '实时 · 5 秒 · 参考图 4 张 · 2 个候选' },
    ],
  });
  const waiting = await agent.use('check_approval', { approvalId: id });
  expect(waiting.text).toContain('还没有批准');

  const done = await approve(id);
  expect(done).toMatchObject({ status: 'approved', decidedBy: 'owner', leftCents: 99_000 });
  expect(done.jobs).toHaveLength(4);
  expect(await spent()).toEqual({ jobs: 4, cents: 1000 });
  // 只在这一份里有效，作品和这一段默认用的都没有变。
  expect((await me.readShot(story.shot.id)).segment.videoModel).toBeNull();
  expect((await me.send('GET', `/api/works/${story.work.id}`)).json<Work>().videoModel).toMatch(
    /^simulated:/,
  );

  const told = await agent.use('check_approval', { approvalId: id });
  expect(told.data).toMatchObject({ status: 'approved', jobs: 4 });
  const progress = await agent.use('check_jobs', { batchId: told.data.batchId });
  expect(progress.data).toMatchObject({ queued: 4, cost: '10.00 元' });
});

test('每一笔都查得到是谁批准的、谁提的、因为哪句话；主人自己点的不写', async () => {
  const story = await me.newReadyShot();
  const { id } = await propose([story.shot]);
  const { jobs } = await approve(id);
  const job = await me.readJob(jobs[0]?.id ?? '');
  expect(job.origin).toEqual({
    agent: 'Claude Code',
    quote: WORDS.owner_words,
    approvalId: id,
    fromAllowance: false,
  });
  expect(job.createdBy).toBe('owner');
  expect(job.events.map(({ message, by }) => [message, by])).toContainEqual([
    `在网页上批准的，是 Claude Code 提的，因为你说：“${WORDS.owner_words}”`,
    'owner',
  ]);
  const mine = await me.submitVideo(await addShot(story));
  expect((await me.readJob(mine.id)).origin).toBeNull();
});

test('点开一项看得到买的是什么：和提交的提示词、定稿、台词一样', async () => {
  const story = await me.newReadyShot();
  const { id } = await propose([story.shot]);
  const response = await me.send('GET', `/api/approvals/${id}/details`);
  const [details] = response.json<(ApprovalDetails | null)[]>();
  const { jobs } = await approve(id);
  const { input } = await studio.db
    .selectFrom('jobs')
    .select('input')
    .where('id', '=', jobs[0]?.id ?? '')
    .executeTakeFirstOrThrow();
  const { request } = input as { request: { prompt: string; imageIds: string[] } };
  expect(details?.prompt).toBe(request.prompt);
  expect(details?.references.map(({ mediaId }) => mediaId)).toEqual(request.imageIds);
  expect(details?.references.map(({ label }) => label)).toContain('阿栀 · 校服 · 脸部特写');
});

test('没有主人的话不能提；全是模拟的直接提交，不用批准', async () => {
  const { shot } = await me.newReadyShot();
  const asked = await agent.tryUse('generate', { ...scopeOf(shot), ...REAL });
  expect([asked.isError, asked.text]).toEqual([true, expect.stringContaining('owner_words')]);
  const said = await agent.use('generate', scopeOf(shot));
  expect(said.data.batchId).toEqual(expect.any(String));
  expect((await me.send('GET', '/api/approvals')).json<ApprovalList>().pending).toEqual([]);
});

test('两个窗口同时点、没收到回答再点，都只提交一次', async () => {
  const { shot } = await me.newReadyShot();
  const { id } = await propose([shot]);
  const { fingerprint } = await read(id);
  const both = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => tryApprove(id, fingerprint),
      () => tryApprove(id, fingerprint),
    ),
  );
  expect(both.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
  expect(both[0]?.json().jobs).toEqual(both[1]?.json().jobs);
  expect((await approve(id)).jobs).toHaveLength(1);
  expect(await spent()).toEqual({ jobs: 1, cents: 250 });
});

test('MAGI-2.5 要为白模另外收费：agent 报价和批准页都写明多少', async () => {
  const { shot } = await me.newReadyShot();
  await agent.use('save_previz', {
    shotId: shot.id,
    code: "person('甲')\ncamera(1, { look: [0, 1, 0] })",
  });
  const how = async (options: object) => {
    const quote = await agent.use('quote', { ...scopeOf(shot), ...REAL, ...options });
    const { id } = await propose([shot], options);
    const [item] = (await read(id)).items;
    return { text: quote.text, data: quote.data, how: item?.how, cents: item?.cents };
  };
  const one = await how({ videoModel: 'magi-2-5' });
  expect(one.text).toContain('共 4.00 元。里面有 1.50 元是为带着的白模另收的');
  expect(one.data.canDo).toMatchObject([{ previz: '照着白模第 1 版（另收 1.50 元）' }]);
  expect(one).toMatchObject({
    how: '实时 · 5 秒 · 参考图 4 张 · 照着白模第 1 版（另收 1.50 元） · 1 个候选',
    cents: 400,
  });
  const two = await how({ videoModel: 'magi-2-5', mode: 'batch', candidates: 2 });
  expect(two.text).toContain('共 4.80 元。里面有 1.80 元是为带着的白模另收的');
  expect(two.how).toContain('照着白模第 1 版（每个候选另收 0.90 元） · 2 个候选');
  // MAGI-2 不另外收，不写。
  const free = await how({});
  expect(free.text).not.toContain('白模');
  expect(free.data.canDo).toMatchObject([{ previz: '照着白模第 1 版' }]);
});

test('带着白模的：批准之前看得到会发出去哪一版；换了一版就不能照旧的提交，价格不变', async () => {
  const { shot } = await me.newReadyShot();
  const write = (height: number) =>
    agent.use('save_previz', {
      shotId: shot.id,
      code: `person('甲')\ncamera(1, { look: [0, 1, 0], height: ${height} })`,
    });
  await write(1);
  const { id } = await propose([shot]);
  const seen = await read(id);
  expect(seen).toMatchObject({
    cents: 250,
    items: [{ how: '实时 · 5 秒 · 参考图 4 张 · 照着白模第 1 版 · 1 个候选' }],
  });
  const details = await me.send('GET', `/api/approvals/${id}/details`);
  expect(details.json()[0].previz).toMatchObject({
    number: 1,
    durationMs: 5000,
    aspectRatio: '9:16',
    trackId: expect.any(String),
  });
  await write(2);
  expect((await read(id)).changes[0]).toBe('镜头 1：白模从第 1 版换成第 2 版');
  expect((await tryApprove(id)).statusCode).toBe(409);
  expect(await spent()).toEqual(NOTHING);
  // 重新提的带着新的一版，批准之后任务里记的也是它。
  const again = await propose([shot]);
  await approve(again.id);
  const job = await studio.db.selectFrom('jobs').select('input').executeTakeFirstOrThrow();
  const { snapshot, request } = job.input as VideoInput;
  expect([snapshot.previz?.number, request.previzId]).toEqual([2, snapshot.previz?.id]);
});

test('提出来之后内容变了：页面写明变了什么，点了也不提交，这一份作废；改回去之前没点过就还能批准', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const { id } = await propose([story.shot, second]);
  const longer = await me.saveShot(second, { durationMs: 8000 });
  const { changes } = await read(id);
  expect(changes).toEqual(['镜头 2：5 秒变成 8 秒', '镜头 2：2.50 元变成 4.00 元']);
  const told = await agent.use('check_approval', { approvalId: id, waitSeconds: 5 });
  expect(told.text).toContain('主人已经不能批准这一份');
  await me.saveShot(longer, { durationMs: 5000 });
  expect((await read(id)).changes).toEqual([]);

  const { shot: first } = story;
  await me.saveShot(first, { action: '低头' });
  const response = await tryApprove(id);
  expect(response.statusCode).toBe(409);
  expect(response.json()).toMatchObject({
    message: expect.stringContaining('镜头 1：画面、台词、定稿或白模改过'),
    latest: { status: 'void' },
  });
  expect(await spent()).toEqual(NOTHING);
  // 作废了就不能再批准，内容改回去也不行。
  expect((await tryApprove(id)).statusCode).toBe(409);
  expect((await agent.use('check_approval', { approvalId: id })).data.status).toBe('void');
});

test('批准和改内容同时：要么照看过的提交，要么一个都不提交', async () => {
  for (const isEditFirst of [true, false]) {
    const { shot } = await me.newReadyShot();
    const { id } = await propose([shot]);
    const { fingerprint } = await read(id);
    const before = await spent();
    const edit = () => me.trySaveShot(shot, { durationMs: 8000 });
    const approving = () => tryApprove(id, fingerprint);
    const [approved, edited] = isEditFirst
      ? (await slowly(studio.pool, 'update on shots', () => overlap(edit, approving))).toReversed()
      : await slowly(studio.pool, 'insert on jobs', () => overlap(approving, edit));
    expect(edited?.statusCode).toBe(200);
    expect(approved?.statusCode).toBe(isEditFirst ? 409 : 200);
    const after = await spent();
    expect(after.cents - before.cents).toBe(isEditFirst ? 0 : 250);
  }
});

test('只写定提的这几段：别的镜头加了、改了，不影响批准', async () => {
  const story = await me.newReadyShot();
  const { episode } = story;
  const said = await agent.use('generate', {
    scope: { kind: 'episode', id: episode.id },
    ...REAL,
    ...WORDS,
  });
  await addShot(story);
  expect((await approve(said.data.approvalId)).jobs).toHaveLength(1);
});

test('提了之后镜头删掉了，写明不在了，点了也不提交', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const { id } = await propose([story.shot, second]);
  expect((await me.send('DELETE', `/api/shots/${second.id}`)).statusCode).toBe(204);
  expect((await read(id)).changes).toEqual(['镜头 2：已经删掉了']);
  expect((await tryApprove(id)).statusCode).toBe(409);
  expect(await spent()).toEqual(NOTHING);
});

test('主人自己先提交过这一段，agent 提的就不能再批准，不会花两次', async () => {
  const { shot } = await me.newReadyShot();
  const { id } = await propose([shot]);
  await me.submitVideo(shot);
  expect((await read(id)).changes).toEqual([expect.stringContaining('镜头 1：现在不能做')]);
  expect((await tryApprove(id)).statusCode).toBe(409);
  expect(await spent()).toEqual(NOTHING);
});

test('预算不够：提的时候就告诉 agent；提了之后才不够的，先不作废，改了上限还能点', async () => {
  const story = await me.newReadyShot({ budgetCents: 100 });
  const refused = await agent.tryUse('generate', { ...scopeOf(story.shot), ...REAL, ...WORDS });
  expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('超过预算')]);
  await me.setBudget(story.work.id, 400);
  const second = await addShot(story);
  const [one, two] = [await propose([story.shot]), await propose([second])];
  await approve(one.id);
  const short = await tryApprove(two.id);
  expect(short.json()).toMatchObject({ error: 'over_budget' });
  expect(await read(two.id)).toMatchObject({ status: 'pending', leftCents: -100, changes: [] });
  await me.setBudget(story.work.id, 500);
  await approve(two.id);
  expect(await spent()).toEqual({ jobs: 2, cents: 500 });
});

test('不批准可以写为什么，agent 看得到；agent 能撤回；都不能再批准', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const { id } = await propose([story.shot]);
  expect((await decline(id, '先别做这个，改成近景')).json<Approval>().status).toBe('declined');
  const told = await agent.use('check_approval', { approvalId: id });
  expect(told.data).toMatchObject({ status: 'declined', reason: '先别做这个，改成近景' });
  const other = await propose([second]);
  await agent.use('withdraw_approval', { approvalId: other.id });
  for (const closed of [id, other.id]) expect((await tryApprove(closed)).statusCode).toBe(409);
  expect((await decline(other.id)).statusCode).toBe(409);
  expect(await spent()).toEqual(NOTHING);
});

test('批准和不批准、撤回同时：先到的算，另一个说明已经怎样了', async () => {
  for (const isApproveFirst of [true, false]) {
    const { shot } = await me.newReadyShot();
    const { id } = await propose([shot]);
    const { fingerprint } = await read(id);
    const before = await spent();
    const yes = () => tryApprove(id, fingerprint);
    const no = () => decline(id);
    const [approved, declined] = isApproveFirst
      ? await slowly(studio.pool, 'insert on jobs', () => overlap(yes, no))
      : (
          await slowly(studio.pool, 'update on agent_approvals', () => overlap(no, yes))
        ).toReversed();
    expect([approved?.statusCode, declined?.statusCode]).toEqual(
      isApproveFirst ? [200, 409] : [409, 200],
    );
    expect((await spent()).jobs - before.jobs).toBe(isApproveFirst ? 1 : 0);
  }
});

test('过了 24 小时没有批准就作废', async () => {
  const { shot } = await me.newReadyShot();
  const { id } = await propose([shot]);
  const expire = (table: string) =>
    studio.pool.query(`alter table ${table} disable trigger user;
      update ${table} set expires_at = now() - interval '1 second' where id = '${id}';
      alter table ${table} enable trigger user`);
  await expire('agent_approvals');
  expect(await read(id)).toMatchObject({ status: 'pending', isExpired: true });
  expect((await tryApprove(id)).json().message).toContain('过了 24 小时');
  expect((await agent.use('check_approval', { approvalId: id })).text).toContain('24 小时');
  const { pending, recent } = (await me.send('GET', '/api/approvals')).json<ApprovalList>();
  expect([pending.length, recent.map((one) => one.isExpired)]).toEqual([0, [true]]);
  expect(await spent()).toEqual(NOTHING);
});

test('同一个镜头再提一份，前一份作废，并告诉 agent', async () => {
  const { shot } = await me.newReadyShot();
  const one = await propose([shot]);
  const two = await propose([shot], { candidates: 2 });
  expect(two.said.text).toContain('之前提的“做 1 个视频”里有重复的');
  expect(await read(one.id)).toMatchObject({ status: 'withdrawn', reason: expect.any(String) });
  expect((await read(two.id)).cents).toBe(500);
});

test('让它停下之后，已经提的主人仍能批准，新的提不了', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const { id } = await propose([story.shot]);
  await me.send('POST', '/api/agent/stop');
  const stopped = await agent.tryUse('generate', { ...scopeOf(second), ...REAL, ...WORDS });
  expect(stopped.isError).toBe(true);
  expect((await approve(id)).status).toBe('approved');
});

test('出图和镜头放在同一份里，一起批准；写明带了哪几张参考图', async () => {
  await chooseImages(me);
  const story = await me.newReadyShot();
  const state = async () =>
    (await me.send('GET', `/api/looks/${story.look.id}/image-generation`)).json();
  const { targets } = await state();
  const said = await agent.use('generate', {
    ...scopeOf(story.shot),
    ...REAL,
    images: [{ lookId: story.look.id, count: 2 }, { locationId: story.location.id }],
    ...WORDS,
  });
  const approval = await read(said.data.approvalId);
  expect(approval.what).toBe('做 1 个视频、3 张图');
  const each = targets[0].cents;
  expect(approval.items.map(({ cents }) => cents)).toEqual([250, each * 2, expect.any(Number)]);
  expect(approval.items[1]?.how).toBe('三视图 · 2 张 · 底图：女，上衣和长裤，长发（自动选的）');
  await approve(approval.id);
  expect(await spent()).toEqual({ jobs: 4, cents: approval.cents });
});

test('用 MiniMax 换造型出图：批准页列出会发出去的定稿图，写明发给谁', async () => {
  await chooseImages(me);
  const { character } = await me.newReadyShot();
  const look = await me.newLook(character.id, '冬装');
  const said = await agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
  const { items, id } = await read(said.data.approvalId);
  expect(items[0]).toMatchObject({
    cents: 32,
    how: '三视图 · 1 张 · 参考图 2 张 · 底图：女，上衣和长裤，长发（自动选的）',
    warnings: [expect.stringContaining('会随请求发给 MiniMax（国内站）')],
  });
  const response = await me.send('GET', `/api/approvals/${id}/details`);
  const [details] = response.json<(ApprovalDetails | null)[]>();
  expect(details?.references.map(({ label }) => label)).toEqual([
    '“校服”定稿的脸部特写',
    '“校服”定稿的正面',
  ]);
});

test('主人选过底图的，agent 出图也用那一张；提了之后主人又换了，那一份就不能批准', async () => {
  await chooseImages(me);
  const { look } = await me.newReadyShot();
  const images = imageClient(me, look);
  const [coat, skirt] = [
    { figure: 'woman', outfit: 'coat', hair: 'short' },
    { figure: 'woman', outfit: 'skirt', hair: 'long' },
  ];
  await images.pickSheet(coat);
  const quote = await agent.use('quote', { images: [{ lookId: look.id }] });
  expect(quote.text).toContain('用的是底图：女，长外套，短发（主人选的）');
  const propose = async () => {
    const said = await agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
    return said.data.approvalId as string;
  };
  const first = await propose();
  expect((await read(first)).items[0]?.how).toContain('底图：女，长外套，短发（你选的）');

  await images.pickSheet(skirt);
  expect((await read(first)).changes).toEqual([
    expect.stringMatching(/底图从“女，长外套，短发（你选的）”换成“女，裙子，长发（你选的）”$/),
  ]);
  expect((await tryApprove(first)).statusCode).toBe(409);
  // 改回自动的也算换了。
  const second = await propose();
  await images.pickSheet(null);
  expect((await tryApprove(second)).statusCode).toBe(409);
  expect((await images.read()).jobs).toEqual([]);

  await images.pickSheet(skirt);
  await approve(await propose());
  const row = await studio.db.selectFrom('jobs').select('input').executeTakeFirstOrThrow();
  expect(row.input).toMatchObject({
    ...{ basis: '底图：女，裙子，长发', base: { asset: 'sheets/woman-skirt-long.png' } },
    written: { sheet: skirt, picked: true },
  });
});

test('更新之前提的出图，造型和地点都不能批准，写明是因为更新', async () => {
  await chooseImages(me);
  const { look, location } = await me.newReadyShot();
  for (const image of [{ lookId: look.id }, { locationId: location.id }]) {
    const said = await agent.use('generate', { images: [image], ...WORDS });
    const id = said.data.approvalId as string;
    // 以前的请求里带着底图，指纹的算法也不一样。提了之后不能改，所以先停下触发器。
    await studio.db.transaction().execute(async (trx) => {
      await sql`set local session_replication_role = replica`.execute(trx);
      await sql`
        update agent_approvals set requests = jsonb_build_array(jsonb_set(
          requests -> 0 #- '{seen,sheet}', '{body}',
          requests -> 0 -> 'body' || '{"sheet": null, "fingerprint": "old"}'
        )) where id = ${id}`.execute(trx);
    });
    expect((await read(id)).changes).toEqual([
      expect.stringMatching(/：是更新之前提的，出图的做法改过了$/),
    ]);
    const response = await tryApprove(id);
    expect(response.statusCode).toBe(409);
    expect(response.json().message).toContain('是更新之前提的');
    expect((await read(id)).status).toBe('void');
  }
  expect(await spent()).toEqual(NOTHING);
});

test('取消以前用 Bedrock 出的图：每一种模型名称，批准页都写明去哪里核对', async () => {
  const { work, look } = await me.newReadyShot();
  await me.setBudget(work.id, 100_000);
  const { queued } = await addOldBedrock(studio, { workId: work.id, lookId: look.id });
  const said = await agent.use('change_jobs', { do: 'cancel', jobIds: queued, ...WORDS });
  const { items } = await read(said.data.approvalId);
  expect(items.map(({ modelLabel, consoleUrl }) => [modelLabel, consoleUrl])).toEqual(
    OLD_LABELS.map((label) => [label, OLD_BILL]),
  );
});

test('取消真实的任务也要批准；状态不明的提不了', async () => {
  const story = await me.newReadyShot();
  const { id } = await propose([story.shot]);
  const { jobs } = await approve(id);
  const jobId = jobs[0]?.id ?? '';
  const said = await agent.use('change_jobs', { do: 'cancel', jobIds: [jobId], ...WORDS });
  expect(said.text).toContain('取消 1 个任务，不花钱');
  expect(await read(said.data.approvalId)).toMatchObject({
    kind: 'cancel',
    free: true,
    cents: 0,
    leftCents: 100_000,
  });
  expect((await me.readJob(jobId)).status).toBe('queued');
  await approve(said.data.approvalId);
  expect((await me.readJob(jobId)).status).toBe('cancelled');
  expect((await spent()).cents).toBe(0);

  const next = await me.submitVideo(await pickReal(await addShot(story)));
  await transitions.startSubmitting(studio.db, next.id);
  await transitions.markUnknown(studio.db, next.id, '连接断了');
  const refused = await agent.tryUse('change_jobs', {
    do: 'cancel',
    jobIds: [next.id],
    ...WORDS,
  });
  expect(refused.isError).toBe(true);
});
async function pickReal(shot: Shot): Promise<Shot> {
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: null,
  });
  return me.readShot(shot.id);
}

test('首页写明有几份等着批准；恢复备份之后全部作废', async () => {
  const { shot, work } = await me.newReadyShot();
  const { id } = await propose([shot]);
  const monthStart = new Date().toISOString();
  const home = async () =>
    (await me.send('GET', `/api/home?${new URLSearchParams({ monthStart })}`)).json<Home>();
  expect((await home()).todos.items).toContainEqual({
    work: { id: work.id, name: work.name },
    kind: 'approval',
    approvalId: id,
    agent: 'Claude Code',
    what: '做 1 个视频',
    cents: 250,
    free: false,
  });
  await transitions.settleRestored(studio.db, '今天 10:00');
  expect(await read(id)).toMatchObject({
    ...{ status: 'void', maybeDone: true },
    reason: expect.stringContaining('备份'),
  });
  expect((await home()).todos.items.filter(({ kind }) => kind === 'approval')).toEqual([]);
  expect((await tryApprove(id)).statusCode).toBe(409);
  expect(await spent()).toEqual(NOTHING);
});

test('绕过工具也花不了：没有批准、批准的不是这一次、直接写数据库，都不行', async () => {
  const story = await me.newReadyShot();
  const { id } = await propose([story.shot]);
  const { activity_id: activityId, requests } = await studio.db
    .selectFrom('agent_approvals')
    .select(['activity_id', 'requests'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const [{ body }] = requests as [{ body: object }];
  const user = { id: ownerId, username: 'owner', role: 'admin' } as const;
  const by = { user, activityId, client: 'claude-code' };
  const post = (url: string, payload: object) =>
    studio.app.agentApp.inject({ method: 'POST', url, payload });
  const asAgent = await callAs({ kind: 'agent', ...by }, () => post('/api/batches', body));
  expect(asAgent.statusCode).toBe(409);
  // 拿着这一份，提交的却是另一个编号。
  const other = await callAs({ kind: 'approval', approvalId: id, ...by }, () =>
    post('/api/batches', { ...body, requestId: crypto.randomUUID() }),
  );
  expect([other.statusCode, other.json().error]).toEqual([409, 'forbidden']);
  // 批准的接口，agent 的那一份里没有。
  const self = await callAs({ kind: 'agent', ...by }, () =>
    post(`/api/approvals/${id}/approve`, { fingerprint: 'a'.repeat(64) }),
  );
  expect(self.statusCode).toBeOneOf([403, 404]);
  const job = await me.submitVideo(await pickReal(story.shot));
  await expect(
    studio.pool.query(
      `insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
          input, estimated_cents, cost_cents, cost_state, status, created_by, agent_activity_id,
          segment_id, shot_id, shot_number, provider_id, video_mode)
        select gen_random_uuid(), '', work_id, kind, model, model_label, simulated, input,
          estimated_cents, cost_cents, cost_state, status, created_by, $1,
          segment_id, shot_id, shot_number, provider_id, video_mode from jobs where id = $2`,
      [activityId, job.id],
    ),
  ).rejects.toThrow('jobs_agent_needs_approval');
  expect(await spent()).toEqual({ jobs: 1, cents: 150 });
});

test('余额不足停下、又变了的：按现在的价格提一份，批准之后接着交', async () => {
  const { shot, work } = await me.newReadyShot();
  const { jobs } = await approve((await propose([shot])).id);
  const jobId = jobs[0]?.id ?? '';
  await studio.db
    .updateTable('jobs')
    .set({
      provider_status: 'paused',
      problem: '余额不足',
      paused_at: new Date(Date.now() - 30 * 60 * 60 * 1000),
    })
    .where('id', '=', jobId)
    .execute();
  const said = await agent.use('change_jobs', { do: 'resume', workId: work.id, ...WORDS });
  const { approvalId } = said.data;
  // 原来占着的那一份会换掉，不是另外再花一份。
  expect(await read(approvalId)).toMatchObject({
    kind: 'resume',
    what: '接着交 1 个任务',
    cents: 250,
    leftCents: 99_750,
    changes: [],
  });
  expect((await me.readJob(jobId)).providerStatus).toBe('paused');
  await approve(approvalId);
  expect((await me.readJob(jobId)).providerStatus).toBeNull();
  expect(await spent()).toEqual({ jobs: 1, cents: 250 });
});

test('把 agent 合的一段改回去，会从模拟换回真的花钱时先写明，看过再点才改', async () => {
  const story = await me.newReadyShot();
  const real = await pickReal(await addShot(story));
  await agent.use('arrange_shots', {
    actions: [{ do: 'merge', shotIds: [story.shot.id, real.id] }],
  });
  const { activities } = (await me.send('GET', '/api/agent')).json<AgentOverview>();
  const undo = (accepted: string[]) =>
    me.send('POST', `/api/agent/activities/${activities[0]?.id}/undo`, { body: { accepted } });
  const segmentOf = async ({ id }: Shot) => (await me.readShot(id)).segment;
  const asked = await undo([]);
  const { turnsReal } = asked.json().latest;
  expect([asked.statusCode, turnsReal]).toEqual([409, [expect.stringContaining('真的花钱')]]);
  expect((await undo(['别的'])).statusCode).toBe(409);
  expect((await segmentOf(real)).id).toBe((await segmentOf(story.shot)).id);
  expect((await undo(turnsReal)).statusCode).toBe(200);
  expect((await segmentOf(real)).videoModel).toBe('magi-2');
});

test('换回旧版时，恢复的数据库里还没有“等你批准”这张表，也照样处理得完', async () => {
  await studio.pool.query(`alter table jobs drop column approval_id cascade;
    drop table agent_approvals`);
  await expect(transitions.settleRestored(studio.db, '今天 10:00')).resolves.toBeDefined();
});

test('恢复备份之后不说没有花钱：请主人先核对，agent 不直接重提；一样的再提时提醒，批准过就不再提', async () => {
  const story = await me.newReadyShot();
  const second = await addShot(story);
  const old = await propose([story.shot]);
  await transitions.settleRestored(studio.db, '今天 10:00');
  const told = await agent.use('check_approval', { approvalId: old.id });
  expect(told.text).toContain('不确定做没做过、有没有花过钱');
  expect(told.text).toContain('现在不要重新提');
  expect(told.text).toContain('https://platform.sandai.cn');
  expect(told.text).not.toMatch(/没有花钱|再提一份/);

  // 别的镜头不用提醒。
  const other = await propose([second]);
  expect((await read(other.id)).mayRepeat).toEqual([]);
  const again = await propose([story.shot, second]);
  expect(again.said.text).toContain('恢复备份之前提过一样的（做 1 个视频）');
  expect((await read(again.id)).mayRepeat).toMatchObject([{ id: old.id, what: '做 1 个视频' }]);
  // 主人看过提醒，核对过了，照样能批准。
  await approve(again.id);
  const { jobs } = await me.shotJobs(story.shot.id);
  await me.post(`/api/jobs/${jobs[0]?.id}/cancel`);
  expect((await read((await propose([story.shot])).id)).mayRepeat).toEqual([]);
});

test('出图那一份：改了描述就说描述改过，不说成价格变了', async () => {
  await chooseImages(me);
  const { look } = await me.newReadyShot();
  const said = await agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
  const response = await me.send('PATCH', `/api/looks/${look.id}`, {
    body: change(look.version, { description: '白衬衫，袖口挽起，深蓝色的裙子，旧书包' }),
  });
  expect(response.statusCode).toBe(200);
  expect((await read(said.data.approvalId)).changes).toEqual([
    expect.stringMatching(/描述、外貌或画风改过$/),
  ]);
});
