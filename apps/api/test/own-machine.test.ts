import { type AgentSource, findPaid, readPaid, submitJobs, transitions } from '@green-fruit/jobs';
import {
  findVideoModel,
  IMAGE_MODELS,
  MUSIC_MODELS,
  VIDEO_MODELS,
  type VideoInput,
} from '@green-fruit/models';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  type AgentOverview,
  type Approval,
  type BatchOptions,
  type BatchQuote,
  type ImageGeneration,
  JOB_KINDS,
  type Job,
  type JobKind,
  type ModelSettings,
  PROTOCOLS,
  type Protocol,
  type Provider,
  type Shot,
  type Work,
} from '@green-fruit/shared';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { z } from 'zod';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { chooseImages, chooseOwnImages } from '../../../test/support/image-settings.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { callAs } from '../src/agent/gate.ts';
import { TOOLS } from '../src/agent/tools/index.ts';
import { type Tool, writeTool } from '../src/agent/tools/tool.ts';
import { settingsClient } from './support.ts';

/** 用主人自己的机器和模拟的不收费：不用预算，agent 也不用等批准；有一个收费的，整份照旧。见 ADR 0036。 */
vi.setConfig({ testTimeout: 60_000 });
const KEY = 'sk-sand-very-secret-7f3a';
const WORDS = { owner_words: '用我自己的机器做' };
/** 没有东西在听，所以只提交，不会真的做。 */
const MACHINE = 'http://127.0.0.1:9';
const OWN = 'self-hosted-magi-2';
const PAID = 'magi-2';
let fake: SandAi;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let ownerId: string;
let agent: AgentClient;
let machine: Provider;
let vendor: Provider;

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
  vendor = await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'Sand.ai', protocol: 'sand_ai' },
    ...{ auth: 'bearer', key: KEY },
  });
  machine = await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: MACHINE },
  });
  agent = await connectAgent(studio);
});
afterEach(() => studio.stop());

/** 一部没有填预算上限的作品，几个可以做的镜头，各用哪个视频模型。 */
async function newShots(models: readonly (string | null)[], budgetCents: number | null = null) {
  const story = await me.newReadyShot({ budgetCents });
  const shots = [story.shot];
  while (shots.length < models.length) {
    const added = await me.newShot(story.scene.id);
    shots.push(await me.saveShot(added, { cast: story.shot.cast, action: '转身' }));
  }
  for (const [index, model] of models.entries()) if (model) await pick(shots[index] as Shot, model);
  return { ...story, workId: story.work.id, shots: shots as [Shot, ...Shot[]] };
}
async function pick(shot: Shot, videoModel: string, replaces: string | null = null) {
  await me.post(`/api/segments/${shot.segment.id}/video-model`, { videoModel, replaces });
}
const scopeOf = (shots: readonly Shot[]) => ({
  scope: { kind: 'segments' as const, ids: shots.map(({ segment }) => segment.id) },
});
const generate = (shots: readonly Shot[], changes: object = {}) =>
  agent.tryUse('generate', { ...scopeOf(shots), ...WORDS, ...changes });
const jobs = () => studio.db.selectFrom('jobs').selectAll().orderBy('id').execute();
const readApproval = async (id: string): Promise<Approval> =>
  (await me.send('GET', `/api/approvals/${id}`)).json();
const approve = async (id: string) =>
  me.send('POST', `/api/approvals/${id}/approve`, {
    body: { fingerprint: (await readApproval(id)).fingerprint },
  });
/** 像网页一样报价再提交。 */
async function submitBatch(shots: readonly Shot[], options: Partial<BatchOptions> = {}) {
  const own = { ...scopeOf(shots), ...options };
  const quote = await me.post<BatchQuote>('/api/batches/quote', own);
  const body = { ...own, requestId: crypto.randomUUID(), fingerprint: quote.fingerprint };
  return { quote, response: await me.send('POST', '/api/batches', { body }) };
}
const NO_BUDGET = { limitCents: null };

test('没有填预算上限：自己的机器和模拟的，一起也好、单个也好，直接就能提交，一分钱都不占', async () => {
  const { shots, workId, look } = await newShots([OWN, null, OWN]);
  const { quote, response } = await submitBatch(shots.slice(0, 2));
  expect(quote).toMatchObject({
    budget: NO_BUDGET,
    real: { jobs: 1, cents: 0, leftCents: null },
    simulated: { jobs: 1, leftCents: null },
  });
  expect([response.statusCode, response.json()]).toEqual([
    201,
    expect.objectContaining({ jobs: 2, queued: 2 }),
  ]);
  const single = await me.submitVideo(shots[2] as Shot);
  expect(single).toMatchObject({ free: true, costCents: 0, status: 'queued' });
  await chooseOwnImages(me, MACHINE);
  const url = `/api/looks/${look.id}`;
  const state = (await me.send('GET', `${url}/image-generation`)).json<ImageGeneration>();
  const drawn = await me.post<ImageGeneration>(`${url}/generated-images`, {
    ...{ requestId: crypto.randomUUID(), count: 1, target: 'sheet', manual: null, revise: null },
    fingerprint: state.targets.find(({ target }) => target === 'sheet')?.fingerprint,
  });
  expect(drawn.jobs[0]).toMatchObject({ free: true, costCents: 0 });
  const work = (await me.send('GET', `/api/works/${workId}`)).json<Work>();
  expect(work.budgetLimitCents).toBeNull();
  const real = (await jobs()).filter(({ simulated }) => !simulated);
  expect(real.map(({ cost_cents }) => cost_cents)).toEqual([0, 0, 0]);
});

test('没有填预算上限：混着一个收费的，整份都不提交，说清楚是哪一个；去掉它就能提交', async () => {
  const { shots } = await newShots([OWN, PAID, null]);
  const { response } = await submitBatch(shots);
  expect(response.statusCode).toBe(409);
  const { error, message } = response.json();
  expect(error).toBe('no_budget');
  expect(message).toContain('镜头 2 的视频（MAGI-2）是收费的');
  expect(message).toContain('不收费的也没有提交');
  expect(message).not.toMatch(/镜头 1|镜头 3/);
  expect(await jobs()).toEqual([]);
  const { response: again } = await submitBatch([shots[0], shots[2] as Shot]);
  expect(again.statusCode).toBe(201);
  // 单个提交收费的也一样。
  const single = await me.trySubmitVideo(shots[1] as Shot);
  expect(single.json()).toMatchObject({ error: 'no_budget' });
  expect(await jobs()).toHaveLength(2);
});

test('agent：不收费的说过要做就直接提交，不用预算、额度和批准；没有主人的话不做', async () => {
  const { shots, look } = await newShots([OWN, null]);
  const quote = await agent.use('quote', scopeOf(shots));
  expect(quote.text).toContain('1 个用主人自己的机器做，不收费');
  expect(quote.text).toContain('不用预算、额度，也不用主人在网页上批准');
  const silent = await generate(shots, { owner_words: '' });
  expect([silent.isError, silent.text]).toEqual([true, expect.stringContaining('要主人先说过')]);
  expect(await jobs()).toEqual([]);

  const said = await generate(shots);
  expect([said.isError, said.text]).toEqual([
    false,
    expect.stringContaining('1 个用主人自己的机器，别的是模拟的，都不收费，不用批准'),
  ]);
  expect(said.data).toMatchObject({ batchId: expect.any(String), jobs: 2 });
  await chooseOwnImages(me, MACHINE);
  const image = { images: [{ lookId: look.id }] };
  expect((await agent.use('quote', image)).text).toMatch(/用主人自己的机器画，不收钱(?!，但)/);
  const drawn = await agent.use('generate', { ...image, ...WORDS });
  expect(drawn.data.jobIds).toHaveLength(1);
  const made = await jobs();
  expect(made.map(({ approval_id, cost_cents }) => [approval_id, cost_cents])).toEqual(
    expect.arrayContaining([[null, 0]]),
  );
  expect(made.every(({ agent_activity_id }) => agent_activity_id !== null)).toBe(true);
  const { rows } = await studio.pool.query('select 1 from agent_approvals');
  expect(rows).toEqual([]);
});

test('agent：混着一个收费的，整份等批准，没有批准之前自己机器的也不做；批准之后一起提交', async () => {
  const { shots, workId } = await newShots([OWN, PAID]);
  // 没有预算上限时连提都提不了，说清楚是哪一个。
  const quote = await agent.use('quote', scopeOf(shots));
  expect(quote.text).toContain('镜头 2 的视频（MAGI-2）是收费的，这部作品还没有预算上限');
  const stuck = await generate(shots);
  expect(stuck.isError).toBe(true);
  expect(stuck.text).toContain('镜头 2 的视频（MAGI-2）是收费的');
  await me.setBudget(workId, 10_000);
  const { data, text } = await generate(shots);
  expect(text).toContain('提了一份等主人批准');
  expect(await jobs()).toEqual([]);
  expect(await readApproval(data.approvalId)).toMatchObject({ free: false, cents: 150 });
  expect((await approve(data.approvalId)).statusCode).toBe(200);
  const made = await jobs();
  expect(made.map(({ model }) => model).toSorted()).toEqual([PAID, OWN].toSorted());
  expect(made.every(({ approval_id }) => approval_id === data.approvalId)).toBe(true);
});

test('agent：镜头不收费、图收费，也算一份，整份等批准', async () => {
  const { shots, look } = await newShots([OWN], 10_000);
  await chooseImages(me);
  const said = await generate(shots, { images: [{ lookId: look.id }] });
  expect(said.text).toContain('提了一份等主人批准');
  expect(await jobs()).toEqual([]);
});

test('提了之后把里面不收费的换成收费的：不能照旧批准，一个都不提交', async () => {
  const { shots } = await newShots([OWN, PAID], 10_000);
  const { data } = await generate(shots);
  await pick(shots[0], PAID, OWN);
  const refused = await approve(data.approvalId);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'quote_changed']);
  expect((await readApproval(data.approvalId)).status).toBe('void');
  expect(await jobs()).toEqual([]);
});

test('更新之前提的、全部不收费的那一份，主人还能照样批准，没有预算上限也行', async () => {
  const { shots, workId } = await newShots([OWN], 10_000);
  // 那时用自己机器的也要批准，和收费的一样提。
  const model = findVideoModel(OWN) as { free: boolean };
  model.free = false;
  const { data } = await generate(shots).finally(() => {
    model.free = true;
  });
  expect(data.approvalId).toEqual(expect.any(String));
  await me.setBudget(workId, null);
  expect((await approve(data.approvalId)).statusCode).toBe(200);
  expect(await jobs()).toMatchObject([{ model: OWN, approval_id: data.approvalId, cost_cents: 0 }]);
});

/** 像 agent 一样直接调用接口，不经过工具。 */
async function asAgent(url: string, body: object, approvalId?: string) {
  const { rows } = await studio.pool.query<{ id: string }>(
    'select id from agent_activities order by id desc limit 1',
  );
  const user = { id: ownerId, username: 'owner', role: 'admin' } as const;
  const by = { user, activityId: rows[0]?.id ?? '', client: 'claude-code' };
  const who = approvalId
    ? ({ kind: 'approval', approvalId, ...by } as const)
    : ({ kind: 'agent', ...by } as const);
  return callAs(who, () => studio.app.agentApp.inject({ method: 'POST', url, payload: body }));
}

test('绕过工具：报价时不收费、提交时已经换成收费的，和直接提交收费的，都拒绝', async () => {
  const { shots } = await newShots([OWN, OWN], 10_000);
  await generate([shots[1] as Shot]);
  const [shot] = shots;
  const options = scopeOf([shot]);
  const free = await me.post<BatchQuote>('/api/batches/quote', options);
  await pick(shot, PAID, OWN);
  const order = (quote: BatchQuote) => ({
    ...options,
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
  });
  const stale = await asAgent('/api/batches', order(free));
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  const paid = await me.post<BatchQuote>('/api/batches/quote', options);
  const refused = await asAgent('/api/batches', order(paid));
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'forbidden']);
  expect(refused.json().message).toContain('镜头 1 的视频（MAGI-2）是收费的，要主人在网页上批准');
  // 自己说不收费，接口不认。
  const claimed = await asAgent('/api/batches', { ...order(paid), free: true });
  expect(claimed.statusCode).toBe(400);
  expect(await jobs()).toHaveLength(1);
});

test('主人正在换成收费的，agent 同时提交：等他换完再看，不会当成不收费的交上去', async () => {
  const { shots } = await newShots([OWN], 10_000);
  const [, said] = await slowly(studio.pool, 'update on segments', () =>
    overlap(
      () => pick(shots[0], PAID, OWN),
      () => generate(shots),
    ),
  );
  expect(said.isError).toBe(true);
  expect(await jobs()).toEqual([]);
  // 再提一次，就是要批准的。
  expect((await generate(shots)).text).toContain('提了一份等主人批准');
  expect(await jobs()).toEqual([]);
});

test('两个会话同时提，一份不收费、一份收费：不收费的照做，收费的照样等批准', async () => {
  const { shots } = await newShots([OWN, PAID], 10_000);
  const other = await connectAgent(studio, 'codex-mcp-client');
  const [free, paid] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => generate(shots.slice(0, 1)),
      () => other.use('generate', { ...scopeOf(shots.slice(1)), ...WORDS }),
    ),
  );
  expect(free.text).toContain('不收费，不用批准');
  expect(paid.text).toContain('提了一份等主人批准');
  expect((await jobs()).map(({ model }) => model)).toEqual([OWN]);
});

test('图片换成收费的供应商之后，照旧的报价提交不了；用工具提就变成等批准', async () => {
  const { look } = await newShots([null], 10_000);
  await chooseOwnImages(me, MACHINE);
  const url = `/api/looks/${look.id}`;
  const sheet = async () =>
    (await me.send('GET', `${url}/image-generation`))
      .json<ImageGeneration>()
      .targets.find(({ target }) => target === 'sheet')?.fingerprint;
  const old = await sheet();
  await agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
  await chooseImages(me);
  const order = (fingerprint: string | undefined) => ({
    ...{ requestId: crypto.randomUUID(), count: 1, target: 'sheet', manual: null, revise: null },
    fingerprint,
  });
  expect((await asAgent(`${url}/generated-images`, order(old))).statusCode).toBe(409);
  const refused = await asAgent(`${url}/generated-images`, order(await sheet()));
  expect(refused.json()).toMatchObject({ error: 'forbidden' });
  const said = await agent.use('generate', { images: [{ lookId: look.id }], ...WORDS });
  expect(said.text).toContain('提了一份等主人批准');
  expect(await jobs()).toHaveLength(1);
});

test('自部署的供应商不能改成收费的；停用了就不能提交', async () => {
  const { shots } = await newShots([OWN]);
  const patch = (changes: object) =>
    me.send('PATCH', `/api/providers/${machine.id}`, {
      body: { version: machine.version, saveId: crypto.randomUUID(), ...changes },
    });
  expect((await patch({ protocol: 'sand_ai' })).statusCode).toBe(400);
  expect((await patch({ baseUrl: '' })).statusCode).toBe(400);
  await me.post(`/api/providers/${machine.id}/disable`);
  expect((await generate(shots)).isError).toBe(true);
  expect((await me.trySubmitVideo(shots[0])).statusCode).toBe(409);
  expect(await jobs()).toEqual([]);
  const settings = (await me.send('GET', '/api/model-settings')).json<ModelSettings>();
  expect(settings.providers.find(({ id }) => id === machine.id)?.disabledAt).not.toBeNull();
});

test('收不收费照模型表和主人填了地址的机器认：少一样、不认识的都当作收费', async () => {
  const nameless = crypto.randomUUID();
  // 接口不让存这样的，直接写进去看程序认不认。
  await studio.pool.query(
    `insert into providers (id, request_id, name, protocol, auth, base_url, save_id)
       values ($1, $1, '没有地址的', 'self_hosted_h3', 'none', '', $1)`,
    [nameless],
  );
  const job = (
    model: string,
    providerId: string | null,
    estimatedCents = 0,
    simulated = false,
  ) => ({
    ...{ kind: 'video' as JobKind, model: { model, simulated }, providerId, estimatedCents },
  });
  const free = [job(OWN, machine.id), job(OWN, null, 250, true), job('随便', null, 0, true)];
  expect(await findPaid(studio.db, free)).toEqual([]);
  const paid = [
    // 名字像自部署的，模型表里没有。
    job('self-hosted-magi-2-pro', machine.id),
    // 模型不收钱，却没有写交给谁、交给了收费的、交给了别的机器、交给了没有地址的。
    job(OWN, null),
    job(OWN, crypto.randomUUID()),
    job(OWN, vendor.id),
    job('self-hosted-h3', machine.id),
    job('self-hosted-h3', nameless),
    // 收费的模型，报价写成 0，或者说是交给自己的机器。
    job(PAID, vendor.id),
    job(PAID, machine.id),
    job('speech-2.8-hd', null),
    // 不收钱的模型，却有价格。
    job(OWN, machine.id, 1),
    // 自己的机器不做的事：拆剧本、配音，写着自己机器的模型也不算。
    { ...job(OWN, machine.id), kind: 'breakdown' as const },
    { ...job(OWN, machine.id), kind: 'speech' as const },
    { ...job(OWN, machine.id), kind: 'image' as const },
  ];
  expect(await findPaid(studio.db, [...free, ...paid])).toEqual(paid);
});

test('数据库和程序认得一样严：每种任务、每个模型、每种接口和地址都比一遍', async () => {
  const providers: (string | null)[] = [null, crypto.randomUUID()];
  const auths: Partial<Record<Protocol, string>> = { sand_ai: 'bearer', minimax: 'bearer' };
  await studio.pool.query('alter table providers disable trigger user');
  await studio.pool.query(`delete from providers;
    alter table providers drop constraint if exists providers_auth_of_protocol`);
  // 每种接口各一个，有地址的、空地址的、没有地址的。只看认不认，所以不管别的限制。
  await studio.pool.query(`do $$ declare one record; begin
    for one in select conname from pg_constraint where conrelid = 'providers'::regclass
        and contype = 'c' loop
      execute format('alter table providers drop constraint %I', one.conname);
    end loop; end $$;
    drop index providers_one_per_video_protocol`);
  for (const protocol of PROTOCOLS) {
    for (const url of [MACHINE, '', null]) {
      const id = crypto.randomUUID();
      providers.push(id);
      await studio.pool.query(
        `insert into providers (id, request_id, name, protocol, auth, base_url, save_id)
           values ($1, $1, $2, $3, $4, $5, $1)`,
        [id, id, protocol, auths[protocol] ?? 'none', url],
      );
    }
  }
  const models = [
    ...new Set([
      ...VIDEO_MODELS.filter(({ simulated }) => !simulated).map(({ model }) => model),
      ...IMAGE_MODELS.flatMap(({ operations }) =>
        Object.values(operations).flatMap((endpoint) => endpoint?.model ?? []),
      ),
      ...MUSIC_MODELS.map(({ model }) => model),
      ...['speech-2.8-hd', 'fake-model', 'self-hosted-magi-2-pro'],
    ]),
  ];
  const all = JOB_KINDS.flatMap((kind) =>
    models.flatMap((model) =>
      providers.flatMap((providerId) =>
        [0, 1].map((estimatedCents) => ({
          ...{ kind, model: { model, simulated: false }, providerId, estimatedCents },
        })),
      ),
    ),
  );
  const paid = new Set(await findPaid(studio.db, all));
  const { rows } = await studio.pool.query<{ own: boolean }>(
    `select is_on_own_machine(kind, model, null, provider, cents) as own
       from unnest($1::text[], $2::text[], $3::uuid[], $4::integer[])
         with ordinality as one (kind, model, provider, cents, at) order by at`,
    [
      all.map(({ kind }) => kind),
      all.map(({ model }) => model.model),
      all.map(({ providerId }) => providerId),
      all.map(({ estimatedCents }) => estimatedCents),
    ],
  );
  const nameOf = ({ kind, model, providerId }: (typeof all)[number]) =>
    `${kind} ${model.model} ${providerId}`;
  const byProgram = all.filter((one) => !paid.has(one)).map(nameOf);
  const byDatabase = all.filter((_, index) => rows[index]?.own).map(nameOf);
  expect(byDatabase).toEqual(byProgram);
  // 三个视频模型各能拍和做声音，一个图片模型；一个出歌、也对歌词，一个出配乐。
  expect(byProgram).toHaveLength(10);
  // 写着用哪个语言模型的，别的都对得上也不算。
  const text = await studio.pool.query(
    `select is_on_own_machine('video', $1, gen_random_uuid(), id, 0) as own from providers
       where protocol = 'self_hosted_magi' and base_url <> ''`,
    [OWN],
  );
  expect(text.rows).toEqual([{ own: false }]);
});

test('直接写数据库也一样：agent 的任务没有批准，只有交给自己机器、一分钱不记的写得进去', async () => {
  const { shots, workId } = await newShots([OWN, PAID], 10_000);
  await generate([shots[0]]);
  const [row] = await jobs();
  const agentSource: AgentSource = { activityId: row?.agent_activity_id ?? '', approvalId: null };
  // 拿自己机器的名义，交给收费的供应商。
  const disguised = submitJobs(studio.db, {
    ...{ requestId: crypto.randomUUID(), workId, userId: ownerId, agent: agentSource },
    jobs: [
      {
        ...{ kind: 'video', item: '', lineId: null, shotNumber: 1, estimatedCents: 0 },
        ...{ segmentId: shots[0].segment.id, shotId: shots[0].id },
        model: { model: OWN, label: '自部署', simulated: false },
        providerId: vendor.id,
        input: row?.input as VideoInput,
      },
    ],
  });
  await expect(disguised).rejects.toThrow('是收费的，要主人在网页上批准');
  const insert = (providerId: string, cents: number) =>
    studio.pool.query(
      `insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
          input, estimated_cents, cost_cents, cost_state, status, created_by, agent_activity_id,
          segment_id, shot_id, shot_number, provider_id, video_mode)
        select gen_random_uuid(), '', work_id, kind, model, model_label, simulated, input,
          $2, $2, cost_state, status, created_by, agent_activity_id,
          segment_id, shot_id, shot_number, $1, video_mode from jobs where id = $3`,
      [providerId, cents, row?.id],
    );
  await expect(insert(vendor.id, 0)).rejects.toThrow('jobs_agent_needs_approval');
  await expect(insert(machine.id, 1)).rejects.toThrow('jobs_agent_needs_approval');
  await insert(machine.id, 0);
  // 地址是空的，不算主人填过。
  await studio.pool.query(`update providers set base_url = '' where id = $1`, [machine.id]);
  await expect(insert(machine.id, 0)).rejects.toThrow('jobs_agent_needs_approval');
  await studio.pool.query('update providers set base_url = $2 where id = $1', [
    machine.id,
    MACHINE,
  ]);
  await expect(
    studio.pool.query('update jobs set cost_cents = 5 where id = $1', [row?.id]),
  ).rejects.toThrow('jobs_agent_needs_approval');
});

test('取消：自己机器上还没做的直接取消；混着收费的整份等批准；状态不明的照旧只有主人能处理', async () => {
  const { shots } = await newShots([OWN, OWN, OWN, PAID], 10_000);
  const own = (await Promise.all(shots.slice(0, 3).map((shot) => me.submitVideo(shot)))) as [
    Job,
    Job,
    Job,
  ];
  const paid = await me.submitVideo(shots[3] as Shot);
  const cancel = (...list: Job[]) =>
    agent.tryUse('change_jobs', { do: 'cancel', jobIds: list.map(({ id }) => id), ...WORDS });
  const stateOf = async ({ id }: Job) => (await me.readJob(id)).status;

  const direct = await cancel(own[0]);
  expect([direct.isError, direct.text]).toEqual([
    false,
    expect.stringContaining('取消了 1 个不收费的任务'),
  ]);
  expect(await stateOf(own[0])).toBe('cancelled');

  const mixed = await cancel(own[1], paid);
  expect(mixed.text).toContain('提了一份等主人批准');
  expect([await stateOf(own[1]), await stateOf(paid)]).toEqual(['queued', 'queued']);
  // 绕过工具直接调用，收费的也取消不了，单个和整批都一样。
  for (const url of [`/api/jobs/${paid.id}/cancel`, `/api/batches/${paid.requestId}/cancel`]) {
    const refused = await asAgent(url, {});
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'forbidden']);
  }
  expect(await stateOf(paid)).toBe('queued');

  await transitions.startSubmitting(studio.db, own[2].id);
  await transitions.markUnknown(studio.db, own[2].id, '连接断了');
  const unknown = await cancel(own[2]);
  expect([unknown.isError, unknown.text]).toEqual([
    true,
    expect.stringContaining('“状态不明”的只能由主人在网页上处理'),
  ]);
  // 一起取消时，能取消的照样取消，没有取消到的说清楚。
  const both = await cancel(own[1], own[2]);
  expect(both.text).toContain('取消了 1 个不收费的任务。有 1 个没有取消到');
  expect([await stateOf(own[1]), await stateOf(own[2])]).toEqual(['cancelled', 'unknown']);
});

test('不收费的提不了“等你批准”：请 agent 直接做', async () => {
  const { shots } = await newShots([OWN], 10_000);
  const job = await me.submitVideo(shots[0]);
  await agent.use('quote', scopeOf(shots)).catch(() => {});
  await generate(shots);
  const refused = await asAgent('/api/approvals', { kind: 'cancel', jobIds: [job.id] });
  expect([refused.statusCode, refused.json().message]).toEqual([
    400,
    expect.stringContaining('都不收费，不用主人批准'),
  ]);
  // 提生成要在它的一步里才做得了，所以临时加一个工具，原样去提，不先分收不收费。
  const { shots: others } = await newShots([OWN, null], 10_000);
  (TOOLS as Tool[]).push(
    writeTool({
      ...{ name: 'propose_anyway', title: '照样去提', description: '', input: z.strictObject({}) },
      run: async ({ call }) => {
        await call('POST', '/api/approvals', { kind: 'submit', shots: scopeOf(others) });
        return { text: '提了', activity: null };
      },
    }),
  );
  onTestFinished(() => void (TOOLS as Tool[]).pop());
  const proposed = await agent.tryUse('propose_anyway');
  expect([proposed.isError, proposed.text]).toEqual([
    true,
    expect.stringContaining('都不收费，不用主人批准，直接用 generate 提交'),
  ]);
  expect((await studio.pool.query('select 1 from agent_approvals')).rows).toEqual([]);
});

test('提交时锁住机器的设置：认完收不收费、还没有写进去，主人改地址要等它', async () => {
  const { shots } = await newShots([OWN]);
  const [said, changed] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => generate(shots),
      () =>
        me.send('PATCH', `/api/providers/${machine.id}`, {
          body: {
            ...{ version: machine.version, saveId: crypto.randomUUID() },
            baseUrl: 'http://127.0.0.1:10',
          },
        }),
    ),
  );
  expect([said.isError, changed.statusCode]).toEqual([false, 200]);
  expect(await jobs()).toHaveLength(1);
});

test('记着花过钱的，写着自己的机器也当作收费：agent 不能直接取消', async () => {
  const { shots } = await newShots([OWN], 10_000);
  const job = await me.submitVideo(shots[0]);
  await generate([shots[0]]);
  await studio.pool.query('update jobs set cost_cents = 5 where id = $1', [job.id]);
  expect(await readPaid(studio.db, { ids: [job.id] })).toEqual([job.id]);
  const refused = await asAgent(`/api/jobs/${job.id}/cancel`, {});
  expect(refused.json()).toMatchObject({ error: 'forbidden' });
  expect((await me.readJob(job.id)).status).toBe('queued');
});

test('混着提了一份，再单独提里面不收费的：当场说清楚原来那一份不能批准了', async () => {
  const { shots, workId } = await newShots([OWN, PAID, OWN], 10_000);
  const { data } = await generate(shots.slice(0, 2));
  // 和那一份没有关系的，不提它。
  const apart = await generate(shots.slice(2));
  expect(apart.text).not.toContain('注意');
  expect(apart.data.outdatedApprovals).toBeUndefined();
  const said = await generate(shots.slice(0, 1));
  expect(said.text).toContain(
    '等主人批准的“做 2 个视频”里也有这几个，现在对不上了，他已经不能批准',
  );
  expect(said.data.outdatedApprovals).toEqual([data.approvalId]);
  expect((await readApproval(data.approvalId)).changes).not.toEqual([]);
  const { activities } = (
    await me.send('GET', `/api/agent?workId=${workId}`)
  ).json<AgentOverview>();
  expect(activities[0]?.summary).toContain('等你批准的“做 2 个视频”里也有这几个，不能再批准了');
  // 收费的重新提一份，原来那一份跟着作废，不用另外撤回。
  const again = await generate(shots.slice(1, 2));
  expect((await readApproval(data.approvalId)).status).toBe('withdrawn');
  expect((await approve(again.data.approvalId)).statusCode).toBe(200);
});

test('一次取消几部作品的：每一部里都留一条记录，只写自己的那几个；再来问一次不会多记', async () => {
  const [one, two] = [await newShots([OWN, OWN]), await newShots([OWN])];
  const made = [];
  for (const shot of [...one.shots, ...two.shots]) made.push(await me.submitVideo(shot));
  const callId = crypto.randomUUID();
  const input = { do: 'cancel', jobIds: made.map(({ id }) => id), ...WORDS };
  const said = await agent.use('change_jobs', input, callId);
  expect(said.text).toContain('取消了 3 个不收费的任务，分在 2 部作品里');
  await agent.use('change_jobs', input, callId);
  const activitiesOf = async (workId: string) =>
    (await me.send('GET', `/api/agent?workId=${workId}`)).json<AgentOverview>().activities;
  const common = { tool: 'change_jobs', status: 'done', quote: WORDS.owner_words, undo: 'no' };
  expect(await activitiesOf(one.workId)).toMatchObject([
    {
      ...{ ...common, summary: '取消了 2 个还没有做完的不收费的任务' },
      target: { page: 'jobs', workId: one.workId },
    },
  ]);
  expect(await activitiesOf(two.workId)).toMatchObject([
    {
      ...{ ...common, summary: '取消了 1 个还没有做完的不收费的任务' },
      target: { page: 'jobs', workId: two.workId },
    },
  ]);
});

test('让它停下之后：自己机器的不说成照常扣费，混着的分开说', async () => {
  const { shots } = await newShots([OWN, PAID], 10_000);
  await generate(shots.slice(0, 1));
  await me.send('POST', '/api/agent/stop');
  const free = await generate(shots.slice(0, 1));
  expect(free.text).toContain('1 个还没有交给主人自己的机器（不收费），会照常交，主人不要的话');
  expect(free.text).not.toContain('扣费');
  const read = await agent.use('quote', scopeOf(shots.slice(1)));
  expect(read.text).toContain('已经提交的任务照常做完，收费的照常扣费');
  await me.send('POST', '/api/agent/resume');
  const { data } = await generate(shots.slice(1));
  await approve(data.approvalId);
  await me.send('POST', '/api/agent/stop');
  const mixed = await generate(shots.slice(0, 1));
  expect(mixed.text).toContain(
    '2 个还没有交给供应商（占用 1.50 元，其中 1 个用主人自己的机器，不收费），会照常交、照常扣费',
  );
});

test('设了预算上限、已经用满了，不收费的也照样能做', async () => {
  const { shots } = await newShots([PAID, OWN], 150);
  await me.submitVideo(shots[0]);
  const { quote, response } = await submitBatch([shots[1] as Shot]);
  expect(quote.real).toMatchObject({ cents: 0, leftCents: 0 });
  expect(response.statusCode).toBe(201);
});
