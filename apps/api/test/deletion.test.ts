import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Database, WRITABLE_WHEN_ARCHIVED } from '@green-fruit/db';
import { transitions } from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import type {
  AgentOverview,
  ArchivedWorks,
  Home,
  Voice,
  Work,
  WorkContents,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { chooseImages } from '../../../test/support/image-settings.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { runBreakdowns, scriptClient } from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { deleteWork, removeFiles } from '../src/deletion.ts';
import { completeJobs, expectRecordsHaveFiles, settingsClient } from './support.ts';

/** 删除整部作品。 */
vi.setConfig({ testTimeout: 60_000 });
let studio: Studio;
let client: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof settingsClient>;
/** 设成 true 时，文件怎么都删不掉。 */
let isStuck = false;
beforeEach(async () => {
  isStuck = false;
  studio = await startStudio({
    wrapMedia: (media): MediaStore => ({
      ...media,
      remove: async (id) => {
        if (isStuck) throw new Error('测试：删不掉');
        await media.remove(id);
      },
    }),
  });
  client = await studio.signedIn('owner', 'admin');
  me = settingsClient(client);
});
afterEach(() => studio.stop());

const get = async <T>(url: string): Promise<T> => {
  const response = await me.send('GET', url);
  expect([url, response.statusCode]).toEqual([url, 200]);
  return response.json();
};
const home = (monthStart = '2020-01-01T00:00:00Z') =>
  get<Home>(`/api/home?${new URLSearchParams({ monthStart })}`);
const archived = () => get<ArchivedWorks>('/api/works/archived');
const contents = (id: string) => get<WorkContents>(`/api/works/${id}/contents`);
const archive = (id: string) => me.post('/api/works/archive', { workIds: [id] });
const tryDelete = ({ id, name }: Pick<Work, 'id' | 'name'>) =>
  me.send('POST', `/api/works/${id}/deletion`, { body: { name } });
const fileCount = () =>
  readdirSync(studio.mediaDirectory).filter((name) => !name.startsWith('.')).length;
const filesGone = () =>
  expect
    .poll(async () => (await studio.db.selectFrom('files_to_remove').selectAll().execute()).length)
    .toBe(0);

/** 什么都有的作品：设定、镜头、配音、视频、选用、剧本、拆分稿、音乐、成片设置、白模，和 agent 做的事。 */
async function tell() {
  const story = await me.newReadyShot({ texts: ['你来了。'] });
  const { work, shot, episode } = story;
  await me.speak(shot.id);
  await completeJobs(studio);
  const video = await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  await me.send('POST', `/api/segments/${shot.segment.id}/selection`, {
    body: { jobId: video.id, replaces: null },
  });
  const scripts = scriptClient(client);
  const { episodes } = await scripts.paste(work.id, '第 1 集 重逢\n1-1 车厢 夜 内\n他睡着了。');
  await scripts.submit(work.id, [episodes[0]?.id ?? '']);
  await runBreakdowns(studio);
  await scripts.confirm(await scripts.settle(await scripts.latest(episodes[0]?.id ?? '')));
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  await me.send('POST', `/api/works/${work.id}/musics?${query}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
    body: { version: 1, saveId: crypto.randomUUID(), fadesIn: true },
  });
  const previz = await me.send('POST', `/api/segments/${shot.segment.id}/previz`, {
    body: {
      ...{ requestId: crypto.randomUUID(), replaces: null },
      code: `person('阿栀', { at: [0, 0] })\ncamera(1, { look: [0, 0], height: 1.2 })`,
    },
  });
  expect(previz.statusCode, previz.body).toBe(200);
  const agent = await connectAgent(studio);
  await agent.use('save_character', { workId: work.id, name: '陆沉', owner_words: '加一个人' });
  await agent.leave();
  return { ...story, video };
}

/** 属于这部作品的表里还有几行，空的不列。 */
async function leftovers(db: Kysely<Database>, workId: string): Promise<Record<string, number>> {
  const { rows: tables } = await sql<{ name: string }>`
    select relname as name from pg_class
      join pg_attribute on attrelid = pg_class.oid and attname = 'work_id'
      where relnamespace = 'public'::regnamespace and relkind = 'r'`.execute(db);
  expect(tables.length).toBeGreaterThan(Object.keys(WRITABLE_WHEN_ARCHIVED).length);
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const { rows } = await sql<{ count: number }>`
      select count(*)::int as count from ${sql.table(name)} where work_id = ${workId}`.execute(db);
    if (rows[0]?.count) counts[name] = rows[0].count;
  }
  return counts;
}

test('先说清会删掉什么；名称打对了才删；记录和文件都没有了，别的作品一点没动，花过的钱对得上', async () => {
  const other = await tell();
  const before = { files: fileCount(), rows: await leftovers(studio.db, other.work.id) };
  const { work, shot } = await tell();
  await archive(work.id);
  const seen = await contents(work.id);
  expect(seen).toMatchObject({
    ...{ name: work.name, episodes: 2, videos: 1, locations: 2, unsent: 0, blocked: [] },
    files: fileCount() - before.files,
  });
  expect(seen.shots).toBeGreaterThan(1);
  expect(seen.bytes).toBeGreaterThan(1000);
  const spent = await home();

  const wrong = await tryDelete({ id: work.id, name: '别的名字' });
  expect([wrong.statusCode, wrong.json().message]).toEqual([
    400,
    expect.stringContaining('没有删'),
  ]);
  expect((await me.readShot(shot.id)).id).toBe(shot.id);

  expect((await tryDelete({ id: work.id, name: ` ${work.name} ` })).statusCode).toBe(204);
  const costs = await studio.db.selectFrom('deleted_costs').selectAll().execute();
  expect(await leftovers(studio.db, work.id)).toEqual({ deleted_costs: costs.length });
  await filesGone();
  expect(fileCount()).toBe(before.files);
  await expectRecordsHaveFiles(studio);
  expect(await leftovers(studio.db, other.work.id)).toEqual(before.rows);
  // 模拟的供应商自己记的，里面有提示词。
  const { rows } = await sql`
    select id from simulated_requests where id not in (
      select provider_job_id from jobs where provider_job_id is not null)`.execute(studio.db);
  expect(rows).toEqual([]);

  const now = await home();
  expect(now.month).toEqual(spent.month);
  expect(now.archived).toBe(0);
  const list = await archived();
  expect(list.works).toEqual([]);
  expect(list.deleted).toMatchObject([{ name: work.name, spending: seen.spending }]);
  for (const url of [
    `/api/works/${work.id}`,
    `/api/works/${work.id}/summary`,
    `/api/works/${work.id}/jobs`,
    `/api/works/${work.id}/settings`,
    `/api/works/${work.id}/episodes`,
    `/api/works/${work.id}/contents`,
    `/api/shots/${shot.id}`,
  ]) {
    expect([url, (await me.send('GET', url)).statusCode]).toEqual([url, 404]);
  }
  const { activities } = await get<AgentOverview>('/api/agent');
  expect(activities.filter(({ workId }) => workId === work.id)).toEqual([]);
  // 清理没用的文件时，也没有多出来的。
  const cleaned = await cleanMedia(studio.db, studio.media, {
    remove: false,
    now: new Date(Date.now() + 48 * 60 * 60 * 1000),
  });
  expect(cleaned).toEqual({ unused: 0, withoutRecord: 0 });
});

test('按月的花费还算在原来那个月；没填单价的次数也还在', async () => {
  const { work } = await tell();
  await studio.pool.query(`
    alter table jobs disable trigger user, drop constraint jobs_belongs_check;
    update jobs set simulated = false, created_at = '2026-10-05', input = input - 'price'
      where kind = 'breakdown';
    update jobs set created_at = '2026-11-05' where kind = 'video';
    alter table jobs enable trigger user`);
  const months = ['2026-10-01T00:00:00+08:00', '2026-11-01T00:00:00+08:00'];
  const read = () => Promise.all(months.map(async (month) => (await home(month)).month));
  const before = await read();
  expect(before[0]?.unpriced).toBe(1);
  await archive(work.id);
  expect((await tryDelete(work)).statusCode).toBe(204);
  expect(await read()).toEqual(before);
});

test('没有归档的不能删；重复删没有关系；删掉之后，没收到回答的新建再来一次也不会又长出来', async () => {
  const requestId = crypto.randomUUID();
  const body = {
    ...{ requestId, name: '青果', aspectRatio: '9:16' },
    ...{ styleType: 'anime', styleDescription: '' },
  };
  const work = await me.post<Work>('/api/works', body);
  expect((await contents(work.id)).blocked).toEqual(['还没有归档。先归档，再删除']);
  expect((await tryDelete(work)).statusCode).toBe(409);
  await archive(work.id);
  expect((await tryDelete(work)).statusCode).toBe(204);
  expect((await tryDelete(work)).statusCode).toBe(204);
  expect((await me.send('POST', '/api/works', { body })).statusCode).toBe(404);
  for (const what of ['archive', 'restore']) {
    const response = await me.send('POST', `/api/works/${what}`, { body: { workIds: [work.id] } });
    expect([what, response.statusCode]).toEqual([what, 404]);
  }
  expect((await get<Work[]>('/api/works')).length).toBe(0);
});

test('钱没有结清的不能删，写明为什么；处理好就能删。没有交出去的直接不做了', async () => {
  const { work, shot } = await me.newReadyShot();
  const { id } = await me.submitVideo(shot);
  // 当作真的花钱的。
  await studio.pool.query(`
    alter table jobs disable trigger user;
    update jobs set simulated = false;
    alter table jobs enable trigger user`);
  await transitions.startSubmitting(studio.db, id);
  await archive(work.id);
  const isBlocked = async (why: string) => {
    expect((await contents(work.id)).blocked).toEqual([expect.stringContaining(why)]);
    const response = await tryDelete(work);
    expect([response.statusCode, response.json()]).toEqual([
      409,
      expect.objectContaining({ message: expect.stringContaining(why), place: 'records' }),
    ]);
  };
  await isBlocked('还没有结果');
  await transitions.markUnknown(studio.db, id, '断开了');
  await isBlocked('不确定有没有扣费');
  await me.post(`/api/jobs/${id}/resolve`, { action: 'charged' });
  expect((await contents(work.id)).blocked).toEqual([]);
  const { spending } = await contents(work.id);
  expect(spending.real.settledCents).toBeGreaterThan(0);

  await me.post('/api/works/restore', { workIds: [work.id] });
  await me.submitVideo(await me.readShot(shot.id));
  await archive(work.id);
  expect((await contents(work.id)).blocked).toEqual([]);
  expect((await tryDelete(work)).statusCode).toBe(204);
  expect((await archived()).deleted).toMatchObject([{ spending: { real: spending.real } }]);
});

test('做好的试听别的作品也在用，不跟着删；花的钱只算一次', async () => {
  await chooseImages(client, { purposes: [] });
  const work = await me.newWork();
  await me.setBudget(work.id, 1000);
  const readVoice = async () =>
    (await get<Voice[]>('/api/voices')).find(({ simulated }) => !simulated) as Voice;
  const { id: voiceId, sample } = await readVoice();
  await me.post(`/api/works/${work.id}/voice-samples`, {
    ...{ requestId: crypto.randomUUID(), voiceId, fingerprint: sample?.fingerprint },
  });
  const { id } = await studio.db.selectFrom('jobs').select('id').executeTakeFirstOrThrow();
  const bytes = Buffer.from('试听');
  const mediaId = crypto.randomUUID();
  await studio.media.write(mediaId, bytes);
  await transitions.startSubmitting(studio.db, id);
  await transitions.receiveResult(studio.db, id, bytes, 12);
  await transitions.saveResult(
    studio.db,
    { id, status: 'downloading', provider_job_id: null },
    {
      ...{ mediaId, byteSize: bytes.length, contentType: 'audio/mpeg', durationMs: 900 },
      ...{ width: null, height: null },
    },
  );
  const before = await home();
  await archive(work.id);
  expect(await contents(work.id)).toMatchObject({ files: 0 });
  expect((await tryDelete(work)).statusCode).toBe(204);
  await filesGone();
  expect((await readVoice()).sample?.result?.mediaId).toBe(mediaId);
  expect((await me.send('GET', `/api/media/${mediaId}`)).statusCode).toBe(200);
  expect((await home()).month).toEqual(before.month);
  expect((await archived()).deleted).toMatchObject([
    { spending: { real: { settledCents: 12, reservedCents: 0 } } },
  ]);
});

test('删到一半断电：记录要么都在，要么都没有；文件下次启动接着删，别处还在用的不删', async () => {
  const { work } = await tell();
  await archive(work.id);
  const before = await leftovers(studio.db, work.id);
  // 最后一步写不进去，前面的全部撤销。
  await studio.pool.query(`
    create function fail_deletion() returns trigger language plpgsql as $$
      begin raise exception '测试：断电'; end $$;
    create trigger fail_deletion before update of deleted_at on works
      for each row execute function fail_deletion()`);
  await expect(deleteWork(studio.db, work.id, work.name)).rejects.toThrow('断电');
  expect(await leftovers(studio.db, work.id)).toEqual(before);
  expect(await studio.db.selectFrom('files_to_remove').selectAll().execute()).toEqual([]);
  await studio.pool.query('drop function fail_deletion() cascade');

  // 记录删好了，文件一个都还没有来得及删。
  isStuck = true;
  expect((await tryDelete(work)).statusCode).toBe(204);
  await expect.poll(() => studio.logs.join('')).toContain('有文件没有删掉');
  const rows = await studio.db.selectFrom('files_to_remove').selectAll().execute();
  expect(rows.length).toBeGreaterThan(5);
  // 其中一个又被别处引用了。
  const [reused] = rows;
  const other = await me.newWork();
  await studio.db
    .insertInto('media_files')
    .values({
      ...{ id: reused?.media_id ?? '', request_id: crypto.randomUUID(), work_id: other.id },
      ...{ content_type: 'image/png', byte_size: 1, width: 1, height: 1 },
    })
    .execute();
  const problems: unknown[] = [];
  await removeFiles(studio.db, studio.media, { onProblem: (error) => problems.push(error) });
  expect(problems).toEqual([]);
  expect(await studio.db.selectFrom('files_to_remove').selectAll().execute()).toEqual([]);
  const exists = rows.map(({ media_id }) => existsSync(join(studio.mediaDirectory, media_id)));
  expect(exists).toEqual([true, ...rows.slice(1).map(() => false)]);
});

test('正要删时别的窗口取回来了，就不删；正在删时来取的，说已经没有了', async () => {
  const { work } = await tell();
  await archive(work.id);
  const restore = () => me.send('POST', '/api/works/restore', { body: { workIds: [work.id] } });
  const [, refused] = await slowly(studio.pool, 'update of archived_at on works', () =>
    overlap(restore, () => tryDelete(work)),
  );
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('没有归档'),
  ]);
  await archive(work.id);
  const [deleted, late] = await slowly(studio.pool, 'update of deleted_at on works', () =>
    overlap(() => tryDelete(work), restore),
  );
  expect([deleted.statusCode, late.statusCode]).toEqual([204, 404]);
});

test('只有主人能在网页上删：成员不行，agent 没有这样的接口，也没有这样的工具', async () => {
  const { work } = await me.newReadyShot();
  await archive(work.id);
  const member = await studio.signedIn('member', 'member');
  for (const [method, url] of [
    ['POST', `/api/works/${work.id}/deletion`],
    ['GET', `/api/works/${work.id}/contents`],
  ] as const) {
    expect((await member.send(method, url, { body: { name: work.name } })).statusCode).toBe(403);
  }
  const routes = [...studio.app.agentApp.registeredRoutes];
  expect(
    routes.filter((route) => /deletion|DELETE \/api\/works\/:id$|contents/.test(route)),
  ).toEqual([]);
});

test('没有放行时，任务、定稿和剧本照样谁也删不掉', async () => {
  const { work } = await tell();
  for (const table of ['jobs', 'approved_references', 'scripts', 'deleted_costs']) {
    if (table === 'deleted_costs') await archive(work.id).then(() => tryDelete(work));
    await expect(studio.pool.query(`delete from ${table}`), table).rejects.toThrow('不可修改');
  }
});

test('名称里连着的几个空白当成一个：照着网页上看到的打，也能删', async () => {
  const work = await me.post<Work>('/api/works', {
    ...{ requestId: crypto.randomUUID(), name: '雨夜  站台', aspectRatio: '9:16' },
    ...{ styleType: 'anime', styleDescription: '' },
  });
  expect(work.name).toBe('雨夜  站台');
  await archive(work.id);
  expect((await tryDelete({ id: work.id, name: '雨夜站台' })).statusCode).toBe(400);
  expect((await tryDelete({ id: work.id, name: '雨夜 站台' })).statusCode).toBe(204);
});

test('agent 对删掉的作品做写的步骤：照常说没有做成，这一步也记得下来', async () => {
  const work = await me.newWork();
  await archive(work.id);
  await tryDelete(work);
  const agent = await connectAgent(studio);
  const said = await agent.tryUse('save_character', { workId: work.id, name: '陆沉' });
  expect([said.isError, said.text]).toEqual([true, expect.stringContaining('没有做成')]);
  const { activities } = await get<AgentOverview>('/api/agent');
  expect(activities[0]).toMatchObject({ status: 'failed', workId: null, tool: 'save_character' });
});
