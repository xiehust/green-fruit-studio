import { type Kysely, sql } from 'kysely';

/** 画风类型多一种：三维动画。原来的“动漫”都是二维的，不变。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table works
      drop constraint works_style_type_check,
      add constraint works_style_type_check
        check (style_type in ('anime', 'anime_3d', 'realistic'))`.execute(db);
}
