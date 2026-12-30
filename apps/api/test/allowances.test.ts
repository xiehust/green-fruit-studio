import { transitions } from '@green-fruit/jobs';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  type AgentCancellation,
  type AgentUnfinished,
  type Allowance,
  type AllowanceTerms,
  type Approval,
  type Provider,
  type Shot,
  seenOf,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { chooseImages, chooseOwnImages } from '../../../test/support/image-settings.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

/** 实时的 5 秒一个 2.50 元。不启动后台，提交了的都停在排队中。 */
vi.setConfig({ testTimeout: 60_000 });
const EACH = 250;
const KEY = 'sk-sand-very-secret-7f3a';
const WORDS = { owner_words: '额度里的你看着花' };
let fake: SandAi;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let agent: AgentClient;

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY: 'ab'.repeat(32) });
  studio = await startStudio({ config: { models } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  await me.post<Provider>('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'Sand.ai', protocol: 'sand_ai' },
    ...{ auth: 'bearer', key: KEY },
  });
  agent = await connectAgent(studio);
});
afterEach(() => studio.stop());

const terms = (cents: number, changes: Partial<AllowanceTerms> = {}): AllowanceTerms => ({
  ...{ cents, expiresAt: null, includesFree: false },
  ...changes,
});
const current = async (workId: string): Promise<Allowance | null> => {
  const all = (await me.send('GET', '/api/allowances')).json<Allowance[]>();
  return all.find(({ work }) => work.id === workId) ?? null;
};
const trySet = async (workId: string, wanted: AllowanceTerms, seen?: Allowance | null) => {
  const now = seen === undefined ? await current(workId) : seen;
  return me.send('POST', `/api/works/${workId}/allowance`, {
    body: { terms: wanted, seen: now && seenOf(now) },
  });
};
async function give(workId: string, wanted: AllowanceTerms): Promise<Allowance> {
  const response = await trySet(workId, wanted);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}
const takeBack = (workId: string) => me.send('DELETE', `/api/works/${workId}/allowance`);

/** 几个可以做的镜头。 */
async function newShots(count: number, budgetCents = 100_000) {
  const story = await me.newReadyShot({ budgetCents });
  const shots = [story.shot];
  while (shots.length < count) {
    const added = await me.newShot(story.scene.id);
    shots.push(await me.saveShot(added, { cast: story.shot.cast, action: '转身' }));
  }
  return { workId: story.work.id, shots: shots as [Shot, ...Shot[]] };
}
const optionsFor = (shots: readonly Shot[], changes: object = {}) => ({
  scope: { kind: 'segments', ids: shots.map(({ segment }) => segment.id) },
  ...{ videoModel: 'magi-2', mode: 'realtime' },
  ...WORDS,
  ...changes,
});
const generate = (shots: readonly Shot[], changes: object = {}, by = agent) =>
  by.use('generate', optionsFor(shots, changes));
const read = async (id: string): Promise<Approval> =>
  (await me.send('GET', `/api/approvals/${id}`)).json();
/** grant 是顺手给的，seen 不写就是现在的那一笔。 */
async function approve(id: string, grant: AllowanceTerms | null = null, seen?: Allowance | null) {
  const { fingerprint, work } = await read(id);
  const now = seen === undefined ? await current(work.id) : seen;
  return me.send('POST', `/api/approvals/${id}/approve`, {
    body: { fingerprint, grant: grant && { terms: grant, seen: now && seenOf(now) } },
  });
}
const realJobs = () =>
  studio.db.selectFrom('jobs').selectAll().where('simulated', '=', false).orderBy('id').execute();

test('额度以内直接提交，回答写还剩多少；不够付整笔的，整笔都等批准，不拆开花', async () => {
  const { workId, shots } = await newShots(3);
  await give(workId, terms(600));
  const first = await generate(shots.slice(0, 1));
  expect(first.text).toContain('从主人给的额度里花的，已经提交：做 1 个视频，一共 2.50 元');
  expect(first.text).toContain('额度还剩 3.50 元（一共 6.00 元）');
  expect(await realJobs()).toHaveLength(1);

  const rest = await generate(shots.slice(1));
  expect(rest.text).toContain('额度只剩 3.50 元，不够付这一整笔');
  expect(rest.text).toContain('现在什么都没有提交');
  expect(await realJobs()).toHaveLength(1);
  expect(await current(workId)).toMatchObject({ usedCents: EACH, leftCents: 350 });
  // 主人批准的不算在额度里。
  expect((await approve(rest.data.approvalId)).statusCode).toBe(200);
  expect(await current(workId)).toMatchObject({ usedCents: EACH, leftCents: 350 });
  expect((await agent.use('read_work', { workId })).data.allowance).toMatchObject({
    left: '3.50 元',
    total: '6.00 元',
  });
});

test('从额度里花的也有一份记录，任务上写明；没有主人的话照样不能花', async () => {
  const { workId, shots } = await newShots(1);
  await give(workId, terms(600));
  const { owner_words: _, ...silent } = optionsFor(shots);
  expect((await agent.tryUse('generate', silent)).text).toContain('owner_words');
  const { data } = await generate(shots);
  expect(await read(data.approvalId)).toMatchObject({
    ...{ status: 'approved', fromAllowance: true, decidedBy: 'owner', cents: EACH },
    quote: WORDS.owner_words,
  });
  const job = await me.readJob(data.jobIds[0]);
  expect(job.origin).toEqual({
    ...{ agent: 'Claude Code', quote: WORDS.owner_words },
    ...{ approvalId: data.approvalId, fromAllowance: true },
  });
  expect(job.events.at(-1)?.message).toContain('从给的额度里花的');
});

test('没收到回答，用同一个编号再问一次，只花一次', async () => {
  const { workId, shots } = await newShots(1);
  await give(workId, terms(600));
  const callId = crypto.randomUUID();
  const [one, two] = await Promise.all([
    agent.use('generate', optionsFor(shots), callId),
    agent.use('generate', optionsFor(shots), callId),
  ]);
  expect(two.data).toEqual(one.data);
  expect(await realJobs()).toHaveLength(1);
  expect(await current(workId)).toMatchObject({ usedCents: EACH });
});

test('按占用算：取消、失败退回的加回来，状态不明的一直占着', async () => {
  const { workId, shots } = await newShots(3);
  await give(workId, terms(750));
  const { data } = await generate(shots);
  const [one, two, three] = data.jobIds as [string, string, string];
  const left = async () => (await current(workId))?.leftCents;
  expect(await left()).toBe(0);
  await me.post(`/api/jobs/${one}/cancel`);
  expect(await left()).toBe(EACH);
  await transitions.startSubmitting(studio.db, two);
  await transitions.markUnknown(studio.db, two, '连接断了');
  expect(await left()).toBe(EACH);
  await me.post(`/api/jobs/${two}/resolve`, { action: 'not_submitted' });
  expect(await left()).toBe(EACH * 2);
  // 实际比预计的多时，如实记，剩下的写 0，不写成负数。
  await studio.db.updateTable('jobs').set({ cost_cents: 2000 }).where('id', '=', three).execute();
  expect(await current(workId)).toMatchObject({ usedCents: 2000, leftCents: 0 });
});

test('两个会话同时花，合起来不会超过额度', async () => {
  const { workId, shots } = await newShots(2);
  await give(workId, terms(EACH + 100));
  const other = await connectAgent(studio, 'codex-mcp-client');
  const [one, two] = await slowly(studio.pool, 'insert on agent_approvals', () =>
    overlap(
      () => generate(shots.slice(0, 1)),
      () => generate(shots.slice(1), {}, other),
    ),
  );
  expect(one.text).toContain('已经提交');
  expect(two.text).toContain('现在什么都没有提交');
  expect(await realJobs()).toHaveLength(1);
  expect(await current(workId)).toMatchObject({ usedCents: EACH, leftCents: 100 });
});

test('收回、改小和花同时：返回之后一分钱都不会再从里面花', async () => {
  for (const isEnd of [true, false]) {
    const { workId, shots } = await newShots(1);
    const seen = await give(workId, terms(600));
    const before = (await realJobs()).length;
    const shrink = () => (isEnd ? takeBack(workId) : trySet(workId, terms(100), seen));
    // 收回先到，花的那一步等它；轮到时额度已经没有了。
    const [changed, said] = await slowly(studio.pool, 'update on agent_allowances', () =>
      overlap(shrink, () => generate(shots)),
    );
    expect(changed.statusCode).toBeOneOf([200, 204]);
    expect(said.text).toContain('现在什么都没有提交');
    expect(await realJobs()).toHaveLength(before);
  }
  // 花的先到：收回要等它做完，之后才返回。
  const { workId, shots } = await newShots(2);
  await give(workId, terms(1000));
  const count = (await realJobs()).length;
  const [spent, ended] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => generate(shots.slice(0, 1)),
      async () => {
        const response = await takeBack(workId);
        return { response, jobs: (await realJobs()).length };
      },
    ),
  );
  expect(spent.text).toContain('已经提交');
  expect(ended).toMatchObject({ jobs: count + 1 });
  expect((await generate(shots.slice(1))).text).toContain('现在什么都没有提交');
});

test('过了期就不能用；让它停下之后一分钱也花不了', async () => {
  const { workId, shots } = await newShots(1);
  await give(workId, terms(600, { expiresAt: new Date(Date.now() + 60_000).toISOString() }));
  await me.send('POST', '/api/agent/stop');
  expect((await agent.tryUse('generate', optionsFor(shots))).isError).toBe(true);
  await me.send('POST', '/api/agent/resume');
  await studio.pool.query(`update agent_allowances set expires_at = now() - interval '1 second'`);
  expect(await current(workId)).toBeNull();
  expect((await generate(shots)).text).toContain('现在什么都没有提交');
  expect(await realJobs()).toEqual([]);
  // 过了期再给一笔，从头算。
  expect(await give(workId, terms(300))).toMatchObject({ limitCents: 300, usedCents: 0 });
});

test('不能超过作品的预算上限；上限后来改小了，以小的为准', async () => {
  const { workId, shots } = await newShots(1, 500);
  const over = await trySet(workId, terms(600));
  expect([over.statusCode, over.json().message]).toEqual([
    400,
    expect.stringContaining('不能超过这部作品的预算上限 5.00 元'),
  ]);
  await give(workId, terms(500));
  await me.setBudget(workId, 200);
  expect(await current(workId)).toMatchObject({ leftCents: 200, isCappedByBudget: true });
  const said = await agent.tryUse('generate', optionsFor(shots));
  expect([said.isError, said.text]).toEqual([true, expect.stringContaining('超过预算')]);
  expect(await realJobs()).toEqual([]);
});

test('批准时顺手给一笔，已经有的加上去；没有批准成就不给；重复点只给一次', async () => {
  const { workId, shots } = await newShots(3);
  const first = await generate(shots.slice(0, 1));
  const grant = terms(2000);
  const both = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => approve(first.data.approvalId, grant),
      () => approve(first.data.approvalId, grant),
    ),
  );
  expect(both.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
  expect(await current(workId)).toMatchObject({ limitCents: 2000, usedCents: 0 });
  await studio.db.updateTable('agent_allowances').set({ limit_cents: 100 }).execute();
  const second = await generate(shots.slice(1, 2));
  await approve(second.data.approvalId, terms(500));
  expect(await current(workId)).toMatchObject({ limitCents: 600, usedCents: 0 });

  await studio.db.updateTable('agent_allowances').set({ limit_cents: 100 }).execute();
  const third = await generate(shots.slice(2));
  await me.saveShot(shots[2] as Shot, { action: '低头' });
  expect((await approve(third.data.approvalId, terms(500))).statusCode).toBe(409);
  expect(await current(workId)).toMatchObject({ limitCents: 100 });
});

test('别处改过的先看新的再改；没收到回答再发一次没有关系；普通成员不能给', async () => {
  const { workId, shots } = await newShots(1);
  const seen = await give(workId, terms(600));
  expect((await trySet(workId, terms(600), null)).statusCode).toBe(200);
  await give(workId, terms(800));
  const stale = await trySet(workId, terms(900), seen);
  expect(stale.json()).toMatchObject({ error: 'version_conflict', latest: { limitCents: 800 } });
  expect((await takeBack(workId)).statusCode).toBe(204);
  expect((await takeBack(workId)).statusCode).toBe(204);

  const { data } = await generate(shots);
  const member = await studio.signedIn('friend', 'member');
  const body = {
    fingerprint: (await read(data.approvalId)).fingerprint,
    grant: { terms: terms(500), seen: null },
  };
  const refused = await member.send('POST', `/api/approvals/${data.approvalId}/approve`, { body });
  expect(refused.statusCode).toBe(403);
  // 不能给额度的，这一份也不当作批准了。
  expect((await read(data.approvalId)).status).toBe('pending');
  const own = await member.send('POST', `/api/works/${workId}/allowance`, {
    body: { terms: terms(500), seen: null },
  });
  expect(own.statusCode).toBe(403);
});

test('自己部署的不收钱，也要在额度里另外放开才不用问', async () => {
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { workId, shots } = await newShots(1);
  const own = { videoModel: 'self-hosted-magi-2', mode: null };
  await give(workId, terms(600));
  expect((await generate(shots, own)).text).toContain('没有放开用主人自己的机器');
  expect((await trySet(workId, terms(0))).statusCode).toBe(400);
  await give(workId, terms(0, { includesFree: true }));
  expect((await generate(shots, own)).text).toContain('用自己的机器，不另外收费');
  expect(await realJobs()).toMatchObject([{ model: 'self-hosted-magi-2', cost_cents: 0 }]);
});

test('用自己的机器出图也一样：没有放开就要批准，放开了就不用问，都不收钱', async () => {
  await chooseOwnImages(me, 'http://127.0.0.1:9');
  const { work, look } = await me.newReadyShot();
  const draw = () => agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
  const quote = await agent.use('quote', { images: [{ lookId: look.id }] });
  expect(quote.text).toContain('用主人自己的机器画，不收钱，但要主人批准');
  const asked = await draw();
  const approval = await read(asked.data.approvalId);
  expect(approval).toMatchObject({ free: true, cents: 0 });
  expect(approval.items[0]).toMatchObject({ free: true, simulated: false, consoleUrl: null });
  await give(work.id, terms(0, { includesFree: true }));
  expect((await draw()).text).toContain('用自己的机器，不另外收费');
});

test('恢复备份之后额度全部收回；取消和再试不能从额度里花', async () => {
  const { workId, shots } = await newShots(1);
  await give(workId, terms(600));
  const { data } = await generate(shots);
  const said = await agent.use('change_jobs', { do: 'cancel', jobIds: data.jobIds, ...WORDS });
  expect(said.text).toContain('提了一份等主人批准');
  await transitions.settleRestored(studio.db, '今天 10:00');
  expect(await current(workId)).toBeNull();
});

const unfinished = async (workId: string) =>
  (await me.send('GET', `/api/agent/unfinished?workId=${workId}`)).json<AgentUnfinished>();
const cancelUnsent = (workId: string) =>
  me.post<AgentCancellation>('/api/agent/unfinished/cancel', { workId });

test('停下、收回之后，写明还有几个照常交、多少钱，agent 也照实说；主人能把还没交出去的一起取消', async () => {
  const { workId, shots } = await newShots(4);
  await give(workId, terms(1000));
  const { data } = await generate(shots.slice(0, 3));
  // 主人自己点的，不算在里面，也不会一起取消。
  await me.post(`/api/segments/${shots[3]?.segment.id}/video-model`, {
    ...{ videoModel: 'magi-2', replaces: null },
  });
  const mine = await me.submitVideo(shots[3] as Shot);
  const [sent, sending] = data.jobIds as [string, string, string];
  await transitions.startSubmitting(studio.db, sent);
  await transitions.saveProviderJobId(studio.db, sent, 'at-vendor');
  await transitions.startSubmitting(studio.db, sending);
  await me.send('POST', '/api/agent/stop');
  expect(await unfinished(workId)).toEqual({
    unsent: { jobs: 2, free: 0, cents: EACH * 2 },
    sent: { jobs: 1, free: 0, cents: EACH },
  });
  const told = await agent.tryUse('generate', optionsFor(shots));
  expect(told.text).toContain('2 个还没有交给供应商（占用 5.00 元），会照常交、照常扣费');
  expect(told.text).toContain('1 个已经交给供应商（2.50 元），会做完');
  expect(told.text).not.toContain('模拟');

  await takeBack(workId);
  expect(await cancelUnsent(workId)).toEqual({
    ...{ cancelled: 1, submitting: 1, submitted: 0, submittedCents: 0, unknown: 0, ended: 0 },
  });
  expect((await me.readJob(mine.id)).status).toBe('queued');
  expect((await me.readJob(sent)).status).toBe('submitted');
  // 正好在提交的，没有交成就取消。
  expect((await me.readJob(sending)).cancelRequested).toBe(true);
  expect((await cancelUnsent(workId)).cancelled).toBe(0);
});

test('一起取消时，图片太忙被拒绝过的不当成没有花钱，留着等主人决定', async () => {
  await chooseImages(me);
  const story = await me.newReadyShot();
  const workId = story.work.id;
  await give(workId, terms(50_000));
  const said = await agent.use('generate', {
    images: [{ lookId: story.look.id, count: 2 }],
    ...WORDS,
  });
  const jobs = (await realJobs()).filter(({ kind }) => kind === 'image');
  const { data } = said;
  expect(data.jobIds).toHaveLength(2);
  const busy = jobs[0]?.id ?? '';
  // 以前用 Bedrock 的，交过两次，供应商都太忙。
  await studio.db.updateTable('jobs').set({ busy_refusals: 2 }).where('id', '=', busy).execute();
  // 太忙的占着时，不再从额度里花新的，整份等批准。
  const asked = await agent.use('generate', {
    images: [{ locationId: story.location.id }],
    ...WORDS,
  });
  expect(asked.text).toContain('因为供应商太忙停着');
  expect((await current(workId))?.busyJobs).toBe(1);

  expect(await cancelUnsent(workId)).toMatchObject({ cancelled: 1, unknown: 1, submitted: 0 });
  expect((await me.readJob(busy)).costCents).toBe((jobs[0]?.estimated_cents ?? 0) * 2);
});

test('一起取消时正好在交的图，也记下要取消，不写成已经交上去了', async () => {
  await chooseImages(me);
  const { work, look } = await me.newReadyShot();
  await give(work.id, terms(50_000));
  await agent.use('generate', { images: [{ lookId: look.id, count: 2 }], ...WORDS });
  const [sending] = (await realJobs()).filter(({ kind }) => kind === 'image');
  await transitions.startSubmitting(studio.db, sending?.id ?? '');
  expect(await cancelUnsent(work.id)).toEqual({
    ...{ cancelled: 1, submitting: 1, submitted: 0, submittedCents: 0, unknown: 0, ended: 0 },
  });
  expect((await me.readJob(sending?.id ?? '')).cancelRequested).toBe(true);
});

test('顺手再加一笔：期限照页面上写的来；加之前别处改过、收回了，就不批准也不加', async () => {
  const { workId, shots } = await newShots(2);
  const expiresAt = new Date(Date.now() + 5 * 24 * 60 * 60_000).toISOString();
  const seen = await give(workId, terms(100, { expiresAt, includesFree: true }));
  const { data: first } = await generate(shots.slice(0, 1));
  const same = terms(500, { expiresAt, includesFree: true });
  expect((await approve(first.approvalId, same)).statusCode).toBe(200);
  expect(await current(workId)).toMatchObject({ limitCents: 600, expiresAt, includesFree: true });

  await give(workId, terms(100));
  const { data: second } = await generate(shots.slice(1));
  const stale = await approve(second.approvalId, same, seen);
  expect(stale.json()).toMatchObject({ error: 'version_conflict', latest: { limitCents: 100 } });
  const now = await current(workId);
  await takeBack(workId);
  const gone = await approve(second.approvalId, same, now);
  expect(gone.json().message).toContain('刚刚收回了');
  expect((await read(second.approvalId)).status).toBe('pending');
  expect(await realJobs()).toHaveLength(1);
  expect(await current(workId)).toBeNull();
});

test('到期看真正花的那一刻：开始时没有到期、等到到期之后的，不能花；给的人停用了也不能用', async () => {
  const { workId, shots } = await newShots(1);
  await give(workId, terms(600, { expiresAt: new Date(Date.now() + 1500).toISOString() }));
  const holder = await studio.pool.connect();
  await holder.query('begin');
  await holder.query('select from works where id = $1 for update', [workId]);
  const said = generate(shots);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await holder.query('commit');
  holder.release();
  expect((await said).text).toContain('现在什么都没有提交');
  expect(await realJobs()).toEqual([]);

  await give(workId, terms(600));
  await studio.addAccount('second', 'admin');
  await studio.pool.query(`update users set disabled_at = now() where username = 'owner'`);
  await expect.poll(async () => (await generate(shots)).text).toContain('现在什么都没有提交');
});

test('恢复过备份之后，那一份整个没有了：先请主人核对，不直接重来；可能做过的也不从额度里花', async () => {
  const { workId, shots } = await newShots(1);
  const missing = await agent.tryUse('check_approval', { approvalId: crypto.randomUUID() });
  expect(missing.text).toContain('也可能是恢复过备份：先不要重新提，请主人到供应商的控制台核对');
  const lost = await agent.tryUse('check_jobs', { batchId: crypto.randomUUID() });
  expect(lost.text).toContain('也可能是恢复过备份');

  await generate(shots);
  await transitions.settleRestored(studio.db, '今天 10:00');
  await give(workId, terms(600));
  expect((await generate(shots)).text).toContain('可能已经花过钱，要主人先核对');
  expect(await realJobs()).toEqual([]);
});
