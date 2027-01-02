import { type Kysely, sql } from 'kysely';

/**
 * MV 是另一种作品：镜头的长短由歌定，见 ADR 0039。
 *
 * 一个镜头从歌里的第几毫秒到第几毫秒，写在 song_spans，和镜头一样多。首尾相接由写的人保证：总是整支一起写。song_cuts 只
 * 记这一版的版本号，两边同时挪切点时才不会互相盖掉。用的是哪首歌，照旧在成片的设置里。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table works
      -- 不叫 kind：任务表里有同名的，连着查时分不清
      add column work_kind text not null default 'series' check (work_kind in ('series', 'mv'))`.execute(
    db,
  );
  await sql`
    create table song_cuts (
      episode_id uuid primary key,
      work_id uuid not null,
      version integer not null check (version > 1),
      save_id uuid not null,
      updated_at timestamptz not null default now(),
      unique (work_id, episode_id),
      foreign key (work_id, episode_id) references episodes (work_id, id) on delete cascade
    )`.execute(db);
  await sql`
    create table song_spans (
      shot_id uuid primary key,
      work_id uuid not null,
      episode_id uuid not null,
      start_ms integer not null check (start_ms >= 0),
      end_ms integer not null check (end_ms > start_ms),
      -- 谁在唱。不唱的为空。
      singer_id uuid,
      foreign key (work_id, shot_id) references shots (work_id, id) on delete cascade,
      foreign key (work_id, episode_id) references song_cuts (work_id, episode_id)
        on delete cascade,
      foreign key (work_id, singer_id) references characters (work_id, id)
        on delete set null (singer_id)
    )`.execute(db);
  await sql`create index song_spans_episode on song_spans (episode_id)`.execute(db);
  await sql`create index song_spans_singer on song_spans (singer_id)`.execute(db);
  for (const table of ['song_cuts', 'song_spans']) {
    await sql`
      select watch_changes(${table}::regclass, 'shots',
        'select work_id as work, episode_id as episode from changed')`.execute(db);
    await sql`select guard_work(${table}::regclass)`.execute(db);
  }
}
