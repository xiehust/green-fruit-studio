import { type Kysely, sql } from 'kysely';

/**
 * 几个镜头合成一段、或者拆开之后，原来的生成段不删，写明它拍的是哪几个镜头。候选和选用都挂在段上，所以
 * 都还在；拆回去时接着用它，不用重做。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 为空表示正在用。不为空时没有镜头属于它，里面是它原来的镜头，按先后；镜头可能后来删了，所以不是外键。
  await sql`
    alter table segments add column retired_shots uuid[]
      check (retired_shots is null or cardinality(retired_shots) > 0)`.execute(db);
  await sql`
    create index segments_retired on segments (scene_id) where retired_shots is not null
  `.execute(db);
}
