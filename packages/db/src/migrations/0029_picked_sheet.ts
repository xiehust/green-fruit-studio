import { type Kysely, sql } from 'kysely';

/**
 * 主人给一个造型选的底图。没有选过、或者改回自动的为空。以前只记在用它出图的任务里，选了还没有出图的，别处（包括
 * agent）看不到。只是选一下，不算改了造型的内容，所以不改 version。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table looks add column picked_sheet jsonb`.execute(db);
  // 照以前网页的算法：最近一次出图用的是自己选的，就还是它。不算刚刚改过，首页的先后不变。
  await sql`alter table looks disable trigger set_updated_at`.execute(db);
  await sql`
    update looks set picked_sheet = latest.written -> 'sheet'
    from (
      select distinct on (look_id) look_id, content -> 'written' as written
      from jobs
        cross join lateral (
          select case when prompt_job_id is null then input else final_input end as content
        ) as used
      where kind = 'image' and look_id is not null
        and content is not null and content ->> 'operation' <> 'recolor'
      order by look_id, created_at desc, id desc
    ) as latest
    where latest.look_id = looks.id
      and (latest.written -> 'picked')::boolean
      and jsonb_typeof(latest.written -> 'sheet') = 'object'`.execute(db);
  await sql`alter table looks enable trigger set_updated_at`.execute(db);
}
