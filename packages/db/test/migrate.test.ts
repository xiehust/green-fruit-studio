import { createDatabase, migrateToLatest } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import * as first from '../src/migrations/0001_accounts_and_works.ts';
import * as second from '../src/migrations/0002_characters_and_locations.ts';
import * as aliases from '../src/migrations/0004_character_aliases.ts';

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
    '0008_scripts',
    '0010_home',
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
