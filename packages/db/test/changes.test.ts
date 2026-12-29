import { CHANGES_CHANNEL, createDatabase, NOT_WATCHED } from '@green-fruit/db';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';

const { pool, connection } = await createTestDatabase();
const db = createDatabase(pool);
const listener = new pg.Client(connection);
interface Change {
  work: string | null;
  episode: string | null;
  kind: string;
}
let received: Change[] = [];

beforeAll(async () => {
  await listener.connect();
  await listener.query(`listen ${CHANGES_CHANNEL}`);
  listener.on('notification', ({ payload }) => received.push(JSON.parse(payload ?? '')));
});
beforeEach(() => {
  received = [];
});
afterAll(async () => {
  await listener.end();
  await db.destroy();
});

/** 做一件事，返回它发出的通知。 */
async function changesOf(work: () => Promise<unknown>): Promise<Change[]> {
  await settled();
  received = [];
  await work();
  await settled();
  return received;
}
/** 通知按事务提交的先后到，所以自己再发一条，收到了就说明前面的都到了。 */
async function settled() {
  const mark = crypto.randomUUID();
  await sql`select pg_notify(${CHANGES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(db);
  const isMark = (one: object) => 'mark' in one && one.mark === mark;
  await expect.poll(() => received.some(isMark)).toBe(true);
  received = received.filter((one) => !isMark(one));
}

const id = () => crypto.randomUUID();
const saved = () => ({ request_id: id(), save_id: id() });

async function newWork() {
  const { id: workId } = await db
    .insertInto('works')
    .values({
      ...{ ...saved(), name: '青果', aspect_ratio: '9:16', style_type: 'anime' },
      ...{ style_description: '', budget_limit_cents: null },
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return workId;
}
async function newEpisode(workId: string, position = 1) {
  const { id: episodeId } = await db
    .insertInto('episodes')
    .values({ ...saved(), work_id: workId, position, title: '' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return episodeId;
}
async function newScene(workId: string, episodeId: string) {
  const { id: locationId } = await db
    .insertInto('locations')
    .values({ ...saved(), work_id: workId, name: id(), description: '' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const { id: sceneId } = await db
    .insertInto('scenes')
    .values({
      ...{ ...saved(), work_id: workId, episode_id: episodeId },
      ...{ location_id: locationId, position: 1, time: '' },
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return sceneId;
}
async function newShots(workId: string, sceneId: string, count: number) {
  const segments = await db
    .insertInto('segments')
    .values(
      Array.from({ length: count }, () => ({ work_id: workId, scene_id: sceneId, save_id: id() })),
    )
    .returning('id')
    .execute();
  return db
    .insertInto('shots')
    .values(
      segments.map((segment, index) => ({
        ...{ ...saved(), work_id: workId, scene_id: sceneId, segment_id: segment.id },
        ...{ number: index + 1, position: index + 1, duration_ms: 3000 },
      })),
    )
    .returning(['id', 'segment_id'])
    .execute();
}

test('每张表要么会发通知，要么写明为什么不用', async () => {
  const { rows } = await sql<{ name: string; notifies: boolean }>`
    select relname as name, exists (
      select from pg_trigger join pg_proc on pg_proc.oid = tgfoid
        where tgrelid = pg_class.oid and not tgisinternal and prosrc like '%pg_notify%'
    ) as notifies
    from pg_class
    where relkind in ('r', 'p') and relnamespace = 'public'::regnamespace
      and relname not like 'kysely_%'
    order by relname`.execute(db);
  expect(rows.length).toBeGreaterThan(30);
  const wrong = rows.filter(({ name, notifies }) => notifies === name in NOT_WATCHED);
  expect(
    wrong,
    '新加的表要在迁移里调用 watch_changes，网页上看不到的写进 NOT_WATCHED，见 packages/db/src/changes.ts',
  ).toEqual([]);
  const names = rows.map(({ name }) => name);
  expect(Object.keys(NOT_WATCHED).filter((name) => !names.includes(name))).toEqual([]);
});

test('写明是哪部作品、哪一集、哪一类；新建、修改和删除都发，没有改到的不发', async () => {
  const workId = await newWork();
  const episodeId = await newEpisode(workId);
  const own = { work: workId, episode: episodeId };
  const sceneId = await newScene(workId, episodeId);
  let shotId = '';
  expect(
    await changesOf(async () => {
      const [shot] = await newShots(workId, sceneId, 1);
      shotId = shot?.id ?? '';
    }),
  ).toEqual([
    { ...own, kind: 'shots' },
    { ...own, kind: 'shots' },
  ]);
  const shots = db.updateTable('shots').set({ action: '抬头' });
  expect(await changesOf(() => shots.where('id', '=', shotId).execute())).toEqual([
    { ...own, kind: 'shots' },
  ]);
  expect(await changesOf(() => shots.where('id', '=', id()).execute())).toEqual([]);
  const remove = () => db.deleteFrom('shots').where('id', '=', shotId).execute();
  expect(await changesOf(remove)).toEqual([{ ...own, kind: 'shots' }]);
  expect(
    await changesOf(() =>
      db.updateTable('works').set({ name: '改名' }).where('id', '=', workId).execute(),
    ),
  ).toEqual([{ work: workId, episode: null, kind: 'works' }]);
  expect(
    await changesOf(() => db.updateTable('video_default').set({ save_id: id() }).execute()),
  ).toEqual([{ work: null, episode: null, kind: 'models' }]);
});

test('一次改几百行、一个事务里改几百次，都只有一条；撤销的不发', async () => {
  const workId = await newWork();
  const sceneId = await newScene(workId, await newEpisode(workId));
  const shots = await newShots(workId, sceneId, 300);
  const update = db.updateTable('shots').set({ action: '抬头' });
  expect(await changesOf(() => update.where('work_id', '=', workId).execute())).toHaveLength(1);
  expect(
    await changesOf(() =>
      db.transaction().execute(async (trx) => {
        for (const shot of shots) {
          await trx
            .updateTable('shots')
            .set({ action: '低头' })
            .where('id', '=', shot.id)
            .execute();
        }
      }),
    ),
  ).toHaveLength(1);
  const undone = async () => {
    const work = db.transaction().execute(async (trx) => {
      await trx.updateTable('shots').set({ action: '回头' }).execute();
      throw new Error('撤销');
    });
    await expect(work).rejects.toThrow('撤销');
  };
  expect(await changesOf(undone)).toEqual([]);
});

test('一次改了很多集、很多部作品时，合起来说', async () => {
  const workId = await newWork();
  for (let position = 1; position <= 21; position += 1) await newEpisode(workId, position);
  const rename = db.updateTable('episodes').set({ title: '改了' });
  expect(await changesOf(() => rename.where('work_id', '=', workId).execute())).toEqual([
    { work: workId, episode: null, kind: 'episodes' },
  ]);
  for (let count = 0; count < 21; count += 1) await newWork();
  expect(await changesOf(() => db.updateTable('works').set({ name: '都改' }).execute())).toEqual([
    { work: null, episode: null, kind: 'works' },
  ]);
});

test('任务写明是哪一集的；只改了网页上看不到的列，不发', async () => {
  const workId = await newWork();
  const episodeId = await newEpisode(workId);
  const [shot] = await newShots(workId, await newScene(workId, episodeId), 1);
  const user = await db
    .insertInto('users')
    .values({ username: 'owner', password_hash: '无', role: 'admin' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const job = () => ({
    ...{ request_id: id(), request_item: '', work_id: workId, shot_number: 1 },
    ...{ model: 'simulated', model_label: '模拟', simulated: true, created_by: user.id },
    ...{ input: '{}', estimated_cents: 1, cost_cents: 1, cost_state: 'reserved' as const },
    ...{ status: 'queued' as const },
  });
  let jobId = '';
  const insert = async () => {
    const row = await db
      .insertInto('jobs')
      .values({
        ...{ ...job(), kind: 'video', video_mode: 'batch' },
        segment_id: shot?.segment_id ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    jobId = row.id;
  };
  const ofShot = { work: workId, episode: episodeId, kind: 'jobs' };
  expect(await changesOf(insert)).toEqual([ofShot]);
  const update = (set: object) =>
    changesOf(() => db.updateTable('jobs').set(set).where('id', '=', jobId).execute());
  expect(await update({ next_attempt_at: new Date() })).toEqual([]);
  expect(await update({ provider_status: 'running' })).toEqual([ofShot]);
  // 自己部署的机器没开：网页上写着。查了几次还没有这个任务：看不到。
  expect(await update({ stall: 'off', stalled_since: new Date() })).toEqual([ofShot]);
  expect(await update({ missing_times: 1 })).toEqual([]);
});

test('退出登录会发，登录和延长登录不发', async () => {
  const { id: userId } = await db
    .insertInto('users')
    .values({ username: 'leaver', password_hash: '无', role: 'member' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const session = { id: 's', user_id: userId, data: '{}', expires_at: new Date() };
  expect(await changesOf(() => db.insertInto('sessions').values(session).execute())).toEqual([]);
  const extend = db.updateTable('sessions').set({ expires_at: new Date() });
  expect(await changesOf(() => extend.execute())).toEqual([]);
  const signOut = db.deleteFrom('sessions').where('id', '=', 's');
  const gone = { work: null, episode: null, kind: 'sessions' };
  expect(await changesOf(() => signOut.execute())).toEqual([gone]);
  expect(await changesOf(() => signOut.execute())).toEqual([]);
});
