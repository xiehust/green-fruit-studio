import { createDatabase, migrateToLatest } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import * as first from '../src/migrations/0001_accounts_and_works.ts';
import * as second from '../src/migrations/0002_characters_and_locations.ts';
import * as shots from '../src/migrations/0003_episodes_and_shots.ts';
import * as aliases from '../src/migrations/0004_character_aliases.ts';
import * as tasks from '../src/migrations/0005_jobs.ts';
import * as selections from '../src/migrations/0006_selections.ts';
import * as providers from '../src/migrations/0007_providers.ts';
import * as videoModels from '../src/migrations/0009_video_models.ts';

const { pool } = await createTestDatabase({ migrated: false });
const db = createDatabase(pool);
afterAll(() => db.destroy());

test('同时执行和重复执行迁移都安全，已有数据保留', async () => {
  const [first, second] = await Promise.all([migrateToLatest(db), migrateToLatest(db)]);
  expect([...first, ...second]).toEqual([
    '0001_accounts_and_works',
    '0002_characters_and_locations',
    '0003_episodes_and_shots',
    '0004_character_aliases',
    '0005_jobs',
    '0006_selections',
    '0007_providers',
    '0009_video_models',
  ]);

  await db
    .insertInto('works')
    .values({
      request_id: crypto.randomUUID(),
      name: '青果',
      aspect_ratio: '9:16',
      style_type: 'anime',
      style_description: '',
      budget_limit_cents: null,
      save_id: crypto.randomUUID(),
    })
    .execute();
  expect(await migrateToLatest(db)).toEqual([]);
  expect(await db.selectFrom('works').select('name').execute()).toEqual([{ name: '青果' }]);
});

test('加别名之前已有的角色，称呼也参加查重', async () => {
  const { pool: empty } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(empty) as unknown as Kysely<unknown>;
  await first.up(upgraded);
  await second.up(upgraded);
  const { rows } = await sql<{ id: string }>`
    insert into works (request_id, save_id, name, aspect_ratio, style_type, style_description)
    values (gen_random_uuid(), gen_random_uuid(), '青果', '9:16', 'anime', '') returning id
  `.execute(upgraded);
  const insert = (name: string, more = sql``, values = sql``) =>
    sql`insert into characters (request_id, save_id, work_id, name, appearance ${more})
        values (gen_random_uuid(), gen_random_uuid(), ${rows[0]?.id}, ${name}, '' ${values})`;
  await insert('阿栀').execute(upgraded);
  await aliases.up(upgraded);
  await expect(
    insert('陆沉', sql`, aliases`, sql`, array['阿栀']`).execute(upgraded),
  ).rejects.toMatchObject({ code: '23505' });
  await upgraded.destroy();
});

test('加视频模型之前已有的任务：视频算实时，配音没有生成方式', async () => {
  const { pool: empty } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(empty);
  const before = [first, second, shots, aliases, tasks, selections, providers];
  for (const { up } of before) await up(upgraded as unknown as Kysely<unknown>);
  await sql`
    insert into users (id, username, password_hash, role)
      values ('00000000-0000-4000-8000-000000000001', 'owner', '', 'admin')`.execute(upgraded);
  await sql`
    insert into works (id, request_id, save_id, name, aspect_ratio, style_type, style_description)
      values ('00000000-0000-4000-8000-000000000002', gen_random_uuid(), gen_random_uuid(),
        '青果', '9:16', 'anime', '')`.execute(upgraded);
  await sql`
    insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
      shot_number, input, estimated_cents, cost_cents, cost_state, status, created_by)
    select gen_random_uuid(), '', '00000000-0000-4000-8000-000000000002', kind, 'm', 'm', true,
      1, '{}', 1, 1, 'reserved', 'queued', '00000000-0000-4000-8000-000000000001'
    from unnest(array['video', 'speech']) as kind`.execute(upgraded);
  // 和真正执行时一样，放在一次事务里。
  await upgraded.transaction().execute((trx) => videoModels.up(trx as unknown as Kysely<unknown>));
  const jobs = await upgraded
    .selectFrom('jobs')
    .select(['kind', 'video_mode'])
    .orderBy('kind')
    .execute();
  expect(jobs).toEqual([
    { kind: 'speech', video_mode: null },
    { kind: 'video', video_mode: 'realtime' },
  ]);
  await expect(
    upgraded
      .updateTable('jobs')
      .set({ video_mode: 'batch' } as never)
      .execute(),
  ).rejects.toThrow('不可修改');
  await upgraded.destroy();
});
