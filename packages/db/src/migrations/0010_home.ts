import { type Kysely, sql } from 'kysely';

/** 首页要一次看完全部作品，靠这两样才快得起来。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 集、场、镜头和设定最近一次改动的时间，用来找到“上次做到哪里”。用触发器，所以不管从哪里改都
  // 不会漏。只改自己这一行，不去动作品和集，同时编辑时不会互相等待。只是先后变了的不算，因为移动
  // 一集时，被挤动的集也都会变；真正移动的那一个由 moveAfter 写明。
  await sql`
    create function set_updated_at() returns trigger language plpgsql as $$
    begin
      new.updated_at := now();
      return new;
    end $$`.execute(db);
  for (const table of [
    'characters',
    'looks',
    'locations',
    'episodes',
    'scenes',
    'segments',
    'shots',
  ]) {
    await sql`alter table ${sql.table(table)} add column updated_at timestamptz`.execute(db);
    // 以前没有记，只知道不早于新建的时候。
    await sql`update ${sql.table(table)} set updated_at = created_at`.execute(db);
    await sql`
      alter table ${sql.table(table)}
        alter column updated_at set default now(),
        alter column updated_at set not null`.execute(db);
    await sql`
      create trigger set_updated_at before update on ${sql.table(table)}
        for each row when (to_jsonb(old) - 'position' is distinct from to_jsonb(new) - 'position')
        execute function set_updated_at()
    `.execute(db);
  }

  // 提交视频时那份内容的哈希。和现在的一样，就一定没有过期，不用把整份取出来比较。它只决定要不要
  // 细看，不代表有没有过期。以前的任务没有，照样细看。
  await sql`alter table jobs add column snapshot_hash text`.execute(db);
}
