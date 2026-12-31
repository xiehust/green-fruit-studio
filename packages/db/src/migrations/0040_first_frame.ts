import { type Kysely, sql } from 'kysely';

/**
 * 选好开场图的镜头怎么拍，见 ADR 0035。from_opening：从那张图开始拍，不然照老办法。opening_plate：要不要一起带着空景，
 * null 是照景别自动。
 *
 * 记在镜头上，不记在生成段上：开场图就是这个镜头的，合成一段再拆开，选过的还在。没有选开场图的，这两样都用不上。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table shots
      add column from_opening boolean not null default true,
      add column opening_plate boolean`.execute(db);
}
