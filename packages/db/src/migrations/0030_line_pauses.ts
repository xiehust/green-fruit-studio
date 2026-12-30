import { type Kysely, sql } from 'kysely';

/** 每句台词说之前停多久，由主人写。以前的都是 0.3 秒，所以照旧。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table lines
      add column pause_ms integer not null default 300 check (pause_ms between 0 and 10000)
  `.execute(db);
}
