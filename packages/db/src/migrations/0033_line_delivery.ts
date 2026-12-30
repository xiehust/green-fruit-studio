import { type Kysely, sql } from 'kysely';

/**
 * 每句台词怎么念，和角色平常怎么念。只存设过的几项，空的就是全部自动。以前的都是自动，所以发给供应商的和现在一样，配好
 * 的也不过期。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['lines', 'characters']) {
    await sql`
      alter table ${sql.table(table)}
        add column delivery jsonb not null default '{}' check (jsonb_typeof(delivery) = 'object')
    `.execute(db);
  }
}
