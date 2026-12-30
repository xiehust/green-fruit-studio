import { WRITABLE_WHEN_ARCHIVED } from '@green-fruit/db';
import { transitions } from '@green-fruit/jobs';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  type AgentOverview,
  type Allowance,
  type Approval,
  type ApprovalList,
  type Archived,
  type ArchivedWorks,
  describeRestored,
  describeUnsettled,
  type HeldJobs,
  type Home,
  isLongArchived,
  type Job,
  type ModelSettings,
  type Provider,
  type Restored,
  type Shot,
  type Work,
  type WorkSummary,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, completeJobs, settingsClient } from './support.ts';

/** 归档和取回来。每个写的接口都拦住了没有，在 archive-writes.test.ts。 */
vi.setConfig({ testTimeout: 60_000 });
const KEY = 'sk-sand-very-secret-7f3a';
const WORDS = { owner_words: '用真的做，花多少我来批' };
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

const get = async <T>(url: string): Promise<T> => {
  const response = await me.send('GET', url);
  expect([url, response.statusCode]).toEqual([url, 200]);
  return response.json();
};
const home = () => get<Home>('/api/home?monthStart=2020-01-01T00:00:00Z');
const summary = (workId: string) => get<WorkSummary>(`/api/works/${workId}/summary`);
const archived = () => get<ArchivedWorks>('/api/works/archived');
const archive = (...workIds: string[]) =>
  me.post<{ works: { id: string }[] }>('/api/works/archive', { workIds });
const restore = (...workIds: string[]) => me.post<Restored>('/api/works/restore', { workIds });
/** 当作很久以前就归档了。 */
const pretendLongAgo = (workId: string) =>
  studio.pool.query(`update works set archived_at = now() - interval '25 hours' where id = $1`, [
    workId,
  ]);
/** 提交一个真的要花钱的视频，还没有交出去。 */
async function submitReal(shot: Shot): Promise<string> {
  await me.send('POST', `/api/segments/${shot.segment.id}/video-model`, {
    body: { videoModel: 'magi-2', replaces: null },
  });
  return (await me.submitVideo(await me.readShot(shot.id))).id;
}
const real = { scope: { kind: 'segments' }, videoModel: 'magi-2', mode: 'realtime' };
const propose = async (shot: Shot): Promise<string> => {
  const scope = { kind: 'segments', ids: [shot.segment.id] };
  return (await agent.use('generate', { ...real, scope, ...WORDS })).data.approvalId;
};
const approve = async (id: string) => {
  const { fingerprint } = await get<Approval>(`/api/approvals/${id}`);
  return me.send('POST', `/api/approvals/${id}/approve`, { body: { fingerprint } });
};

test('归档之后哪里都不出现，也不算进数字；另外有一处看得到，内容照样能看；取回来和原来一样', async () => {
  const kept = await me.newReadyShot();
  const { work, shot, episode } = await me.newReadyShot();
  await me.submitVideo(shot);
  await completeJobs(studio);
  const before = await home();
  expect([before.works.length, before.archived]).toEqual([2, 0]);
  expect(before.todos.items.map((todo) => todo.work.id)).toContain(work.id);
  expect(before.latest?.episode.id).toBe(episode.id);
  const opened = await summary(work.id);
  expect(opened.archived).toBeNull();

  expect((await archive(work.id)).works).toMatchObject([{ id: work.id }]);
  const after = await home();
  expect(after.works.map(({ id }) => id)).toEqual([kept.work.id]);
  expect(after.todos.items.filter((todo) => todo.work.id === work.id)).toEqual([]);
  expect(after.latest?.episode.id).toBe(kept.episode.id);
  expect([after.active.total, after.archived]).toEqual([0, 1]);
  // 花过的钱不会因为归档就少了。
  expect(after.month).toEqual(before.month);
  expect((await get<Work[]>('/api/works')).map(({ id }) => id)).toEqual([kept.work.id]);
  const { works } = await get<ModelSettings>('/api/model-settings');
  expect(works.map(({ id }) => id)).toEqual([kept.work.id]);

  expect(await archived()).toMatchObject({
    works: [{ id: work.id, episodes: 1, shots: 1, archived: { unsettled: { sent: 0 } } }],
    deleted: [],
  });
  expect((await summary(work.id)).archived?.at).toBeTruthy();
  expect((await get<Work>(`/api/works/${work.id}`)).archivedAt).toBeTruthy();
  expect((await me.shotJobs(shot.id)).candidates).toHaveLength(1);

  expect(await restore(work.id)).toEqual({
    works: [{ id: work.id, name: work.name }],
    ...{ resumed: 0, resumedCents: 0 },
    cancelled: 0,
    endedAllowances: 0,
  });
  expect(await home()).toEqual(before);
  expect(await summary(work.id)).toEqual(opened);
});

test('一次归档几部，要么都归档；重复归档、重复取回来都没有关系；不存在的跳过', async () => {
  const [a, b] = [await me.newWork(), await me.newWork()];
  const nobody = crypto.randomUUID();
  expect((await archive(a.id, b.id, nobody)).works).toHaveLength(2);
  const { works } = await archived();
  // 再来一次，归档的时间不变。
  await archive(a.id, b.id);
  expect((await archived()).works).toEqual(works);
  expect((await restore(a.id, b.id)).works).toHaveLength(2);
  expect((await restore(a.id, b.id)).works).toEqual([]);
  const none = await me.send('POST', '/api/works/archive', { body: { workIds: [nobody] } });
  expect(none.statusCode).toBe(404);
});

test('已经交出去的照常收回来；还没交出去的先不交，取回来接着交', async () => {
  const { work, shot } = await me.newReadyShot();
  const sent = await submitReal(shot);
  await transitions.startSubmitting(studio.db, sent);
  await transitions.saveProviderJobId(studio.db, sent, 'made-1');
  const second = await me.saveShot(await me.newShot(shot.scene.id), {
    cast: shot.cast,
    action: '转身',
  });
  const unsent = await submitReal(second);
  const { works } = await me.post<{ works: { archived: unknown }[] }>('/api/works/archive', {
    workIds: [work.id],
  });
  expect(works[0]?.archived).toMatchObject({
    unsettled: { sent: 1, unsent: 1, unsentCents: 150, waiting: 0 },
  });

  // 后台走的就是这几步。
  expect(await transitions.startSubmitting(studio.db, unsent)).toBe(false);
  expect((await me.readJob(unsent)).status).toBe('queued');
  const at = { id: sent, provider_job_id: 'made-1' };
  await transitions.startDownloading(studio.db, { ...at, status: 'submitted' }, 250);
  const mediaId = crypto.randomUUID();
  await studio.media.write(mediaId, Buffer.from('视频'));
  await transitions.saveResult(
    studio.db,
    { ...at, status: 'downloading' },
    {
      ...{ mediaId, byteSize: 6, contentType: 'video/mp4', durationMs: 5000 },
      ...{ width: 768, height: 1366 },
    },
  );
  expect(await me.readJob(sent)).toMatchObject({ status: 'succeeded', costCents: 250 });

  // 取回来之前就说清楚会接着扣费。
  const before = (await summary(work.id)).archived as Archived;
  expect(describeUnsettled(before.unsettled).join()).toContain(
    '一天之内取回来会接着交（照常扣费，约 1.50 元），过了一天就取消',
  );
  const back = await restore(work.id);
  expect(back).toMatchObject({ resumed: 1, resumedCents: 150, cancelled: 0 });
  expect(describeRestored(back)).toEqual(['没交出去的 1 个生成接着交（照常扣费，约 1.50 元）']);
  expect(await transitions.startSubmitting(studio.db, unsent)).toBe(true);
});

test('状态不明的，归档之后也能结清，不会再花钱', async () => {
  const { work, shot } = await me.newReadyShot();
  const id = await submitReal(shot);
  await transitions.startSubmitting(studio.db, id);
  await transitions.markUnknown(studio.db, id, '断开了');
  await archive(work.id);
  expect((await summary(work.id)).archived?.unsettled).toMatchObject({ waiting: 1, sent: 0 });
  const done = await me.post<Job>(`/api/jobs/${id}/resolve`, { action: 'not_submitted' });
  expect(done).toMatchObject({ status: 'cancelled', costCents: 0 });
  expect((await summary(work.id)).archived?.unsettled).toMatchObject({ waiting: 0, cents: 0 });
});

test('归档超过一天才取回来：没交出去的取消，额度收回，都说明白', async () => {
  const { work, shot } = await me.newReadyShot();
  await me.post(`/api/works/${work.id}/allowance`, {
    terms: { cents: 1000, expiresAt: null, includesFree: false },
    seen: null,
  });
  const id = await submitReal(shot);
  await archive(work.id);
  await pretendLongAgo(work.id);
  const { at, unsettled } = (await summary(work.id)).archived as Archived;
  expect(describeUnsettled(unsettled, { isOld: isLongArchived(at, Date.now()) }).join()).toContain(
    '取回来就取消，不花钱',
  );
  expect(await restore(work.id)).toMatchObject({ resumed: 0, cancelled: 1, endedAllowances: 1 });
  expect(await me.readJob(id)).toMatchObject({ status: 'cancelled', costCents: 0 });
  expect(await get<Allowance[]>('/api/allowances')).toEqual([]);
});

test('等批准的归档之后不能批，也不作废；取回来还能批。额度停用，取回来接着能用', async () => {
  const { work, shot } = await me.newReadyShot();
  const id = await propose(shot);
  await me.post(`/api/works/${work.id}/allowance`, {
    terms: { cents: 1000, expiresAt: null, includesFree: false },
    seen: null,
  });
  await archive(work.id);
  expect((await summary(work.id)).archived?.unsettled).toMatchObject({
    ...{ approvals: 1, hasAllowance: true, cents: 0 },
  });
  expect((await get<ApprovalList>('/api/approvals')).pending).toEqual([]);
  expect((await get<AgentOverview>('/api/agent')).approvals.total).toBe(0);
  expect(await get<Allowance[]>('/api/allowances')).toEqual([]);
  const refused = await approve(id);
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  expect(await get<Approval>(`/api/approvals/${id}`)).toMatchObject({
    ...{ status: 'pending', isArchived: true, jobs: [] },
  });
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toEqual([]);

  await restore(work.id);
  expect(await get<Allowance[]>('/api/allowances')).toHaveLength(1);
  expect((await approve(id)).statusCode).toBe(200);
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toHaveLength(1);
});

test('余额不足停下、要确认的，归档之后不能确认接着交', async () => {
  const { work, shot } = await me.newReadyShot();
  const id = await submitReal(shot);
  await studio.pool.query(
    `update jobs set provider_status = 'paused', paused_at = now() - interval '2 days'
      where id = $1`,
    [id],
  );
  const url = `/api/works/${work.id}/held-jobs`;
  const { fingerprint } = await get<HeldJobs>(url);
  await studio.pool.query(`update jobs set confirm_reasons = '{waited}' where id = $1`, [id]);
  await archive(work.id);
  // 要先确认的，取回来也不会自己接着交。
  expect((await summary(work.id)).archived?.unsettled).toMatchObject({ unsent: 0, waiting: 1 });
  const refused = await me.send('POST', `${url}/confirm`, { body: { fingerprint } });
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  await restore(work.id);
  expect((await me.send('POST', `${url}/confirm`, { body: { fingerprint } })).statusCode).toBe(200);
});

test('agent：主人说过才能归档；归档之后读得到，写的都拒绝并说清为什么；能取回来，也能改回去', async () => {
  const { work, shot, episode } = await me.newReadyShot();
  const other = await me.newWork();
  const silent = await agent.tryUse('save_work', { workId: work.id, archived: true });
  expect([silent.isError, silent.text]).toEqual([true, expect.stringContaining('主人')]);
  const mixed = await agent.tryUse('save_work', {
    ...{ workId: work.id, archived: true, name: '顺便改名', owner_words: '归档吧' },
  });
  expect(mixed.isError).toBe(true);
  expect((await get<Work[]>('/api/works')).length).toBe(2);

  await agent.use('save_work', { workId: work.id, archived: true, owner_words: '这部先归档' });
  const listed = await agent.use('list_works');
  expect(listed.data.works.map((one: { workId: string }) => one.workId)).toEqual([other.id]);
  expect(listed.data.archived).toEqual([{ workId: work.id, name: work.name }]);
  const read = await agent.use('read_work', { workId: work.id });
  expect(read.text).toContain('已归档');
  expect(read.data.archivedAt).toBeTruthy();
  // 每个读的都写在最前面，不让它照着下一步去问主人。
  const reads = [
    ['read_work', { workId: work.id }],
    ['read_episode', { episodeId: episode.id }],
    ['read_shot', { shotId: shot.id }],
    ['read_final', { episodeId: episode.id }],
    ['read_settings', { workId: work.id }],
    ['view_previz', { shotId: shot.id }],
    ['check_jobs', { workId: work.id }],
    ['quote', { scope: { kind: 'segments', ids: [shot.segment.id] } }],
  ] as const;
  for (const [tool, input] of reads) {
    const said = await agent.use(tool, input);
    expect([tool, said.text]).toEqual([tool, expect.stringMatching(/^（这部作品已归档，只能看/)]);
  }
  expect((await agent.use('read_work', { workId: other.id })).text).not.toContain('已归档');

  for (const [tool, input] of [
    ['edit_shot', { shotId: shot.id, version: shot.version, action: '改一改' }],
    ['save_character', { workId: work.id, name: '陆沉' }],
    ['add_script', { workId: work.id, text: '第 1 集 重逢\n1-1 车厢 夜 内\n他睡着了。' }],
    ['generate', { scope: { kind: 'segments', ids: [shot.segment.id] } }],
    ['generate', { ...real, scope: { kind: 'segments', ids: [shot.segment.id] }, ...WORDS }],
  ] as const) {
    const said = await agent.tryUse(tool, input);
    expect([tool, said.isError, said.text]).toEqual([
      tool,
      true,
      expect.stringContaining('这部作品已归档，只能看，不能改'),
    ]);
  }
  const { activities } = await get<AgentOverview>(`/api/agent?workId=${work.id}`);
  const step = activities.find(({ status, tool }) => status === 'done' && tool === 'save_work');
  expect(step).toMatchObject({ summary: `归档了作品“${work.name}”`, quote: '这部先归档' });

  const undone = await me.send('POST', `/api/agent/activities/${step?.id}/undo`, { body: {} });
  expect(undone.statusCode, undone.body).toBe(200);
  expect((await get<Work>(`/api/works/${work.id}`)).archivedAt).toBeNull();
  await archive(work.id);
  await agent.use('save_work', { workId: work.id, archived: false, owner_words: '接着做这部' });
  expect((await get<Work>(`/api/works/${work.id}`)).archivedAt).toBeNull();
});

test('归档时别处正好在保存：等它存好再归档', async () => {
  const { work, shot } = await me.newReadyShot();
  // 先改镜头，再换出场的人：写到第二步时，第一步已经锁住了作品。
  const [saved] = await slowly(studio.pool, 'insert on shot_cast', () =>
    overlap(
      () => me.trySaveShot(shot, { action: '先存的', cast: shot.cast }),
      () => archive(work.id),
    ),
  );
  expect(saved.statusCode).toBe(200);
  expect((await summary(work.id)).archived).not.toBeNull();
  expect((await me.readShot(shot.id)).action).toBe('先存的');
});

test('归档写到一半时来保存、来提交的，等到归档好之后被拦下', async () => {
  const { work, shot } = await me.newReadyShot();
  const [, saved] = await slowly(studio.pool, 'update of archived_at on works', () =>
    overlap(
      () => archive(work.id),
      () => me.trySaveShot(shot, { action: '晚了一步' }),
    ),
  );
  expect([saved.statusCode, saved.json().error]).toEqual([409, 'work_archived']);
  expect((await me.readShot(shot.id)).action).toBe(shot.action);
  await restore(work.id);
  const [, submitted] = await slowly(studio.pool, 'update of archived_at on works', () =>
    overlap(
      () => archive(work.id),
      () => me.trySubmitVideo(shot),
    ),
  );
  expect([submitted.statusCode, submitted.json().error]).toEqual([409, 'work_archived']);
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toEqual([]);
});

test('后台正要交出去时归档：要么已经交了照常做完，要么没有交', async () => {
  const { work, shot } = await me.newReadyShot();
  const { id } = await me.submitVideo(shot);
  const [, isSent] = await slowly(studio.pool, 'update of archived_at on works', () =>
    overlap(
      () => archive(work.id),
      () => transitions.startSubmitting(studio.db, id).catch((error) => error.code),
    ),
  );
  expect([false, 'GF001']).toContain(isSent);
  expect((await me.readJob(id)).status).toBe('queued');
});

test('打开着的旧表单，归档又取回来之后照样存得上', async () => {
  const { work, shot } = await me.newReadyShot();
  await archive(work.id);
  await restore(work.id);
  expect((await me.trySaveShot(shot, { action: '接着写' })).statusCode).toBe(200);
  const saved = await me.send('PATCH', `/api/works/${work.id}`, {
    body: change((await get<Work>(`/api/works/${work.id}`)).version, { name: '新名字' }),
  });
  expect(saved.statusCode).toBe(200);
});

test('每张属于作品的表都有人看着，归档之后照样能写的都写明了为什么', async () => {
  const { rows } = await sql<{ name: string; guards: string[] }>`
    select relation.relname as name, coalesce(array_agg(trigger.tgname::text order by trigger.tgname)
        filter (where trigger.tgname like 'guard_work_%'), '{}') as guards
      from pg_class as relation
      join pg_attribute as own on own.attrelid = relation.oid and own.attname = 'work_id'
      left join pg_trigger as trigger on trigger.tgrelid = relation.oid
      where relation.relnamespace = 'public'::regnamespace and relation.relkind = 'r'
      group by relation.relname order by relation.relname`.execute(studio.db);
  expect(rows.length).toBeGreaterThan(30);
  const missing = rows.filter(({ guards }) => guards.length !== 3).map(({ name }) => name);
  expect(missing, '在这张表的迁移里调用 guard_work，写法见 0032').toEqual([]);
  // 写明的都真的有。
  const names = rows.map(({ name }) => name);
  expect(Object.keys(WRITABLE_WHEN_ARCHIVED).filter((name) => !names.includes(name))).toEqual([]);
});
