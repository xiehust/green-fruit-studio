import { createDatabase, migrateToLatest } from '@green-fruit/db';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';

const { pool } = await createTestDatabase({ migrated: false });
const db = createDatabase(pool);
afterAll(() => db.destroy());

test('同时执行和重复执行迁移都安全，已有数据保留', async () => {
  const [first, second] = await Promise.all([migrateToLatest(db), migrateToLatest(db)]);
  expect([...first, ...second]).toEqual([
    '0001_accounts_and_works',
    '0002_characters_and_locations',
    '0003_episodes_and_shots',
    '0004_jobs',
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
