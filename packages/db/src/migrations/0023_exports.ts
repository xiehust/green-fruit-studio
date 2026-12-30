import { type Kysely, sql } from 'kysely';

/**
 * 导出过的成片，和正在做的。plan 是提交时固定下来的全部内容，之后改镜头、裁切和音乐，都不影响这一份。
 *
 * 不放进 jobs：那是花钱的账本，导出不花钱。kind 里的 pack 是素材包，存成 zip。
 *
 * export_files 是还没有做完的那几份要用的文件，做完就删掉这些行：外键保证途中不会有人把它们删掉。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table media_files
      drop constraint media_files_kind_check,
      add constraint media_files_kind_check check (
        case
          when content_type in ('image/png', 'image/jpeg', 'image/webp')
            then width is not null and height is not null and duration_ms is null
          when content_type in ('audio/wav', 'audio/mpeg')
            then width is null and height is null and duration_ms is not null
          when content_type = 'video/mp4'
            then width is not null and height is not null and duration_ms is not null
          when content_type = 'application/zip'
            then width is null and height is null and duration_ms is null
          else false
        end
      )`.execute(db);
  await sql`
    create table exports (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null,
      episode_id uuid not null,
      kind text not null check (kind in ('video', 'pack')),
      plan jsonb not null check (jsonb_typeof(plan) = 'object'),
      status text not null default 'queued'
        check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
      -- 做到了多少，0 到 1，和照这一次的速度还要多久。
      progress real not null default 0 check (progress between 0 and 1),
      remaining_ms integer check (remaining_ms >= 0),
      -- 开始过几次还没有进展。程序每次都在同一个地方出错时，不能一直重来。
      attempts integer not null default 0,
      cancel_requested_at timestamptz,
      problem text not null default '',
      media_id uuid unique,
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      finished_at timestamptz,
      unique (work_id, id),
      check ((status = 'succeeded') = (media_id is not null)),
      check ((status in ('succeeded', 'failed', 'cancelled')) = (finished_at is not null)),
      foreign key (work_id, episode_id) references episodes (work_id, id) on delete cascade,
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index exports_episode on exports (episode_id, created_at)`.execute(db);
  await sql`
    create index exports_unfinished on exports (created_at) where status in ('queued', 'running')
  `.execute(db);
  await sql`
    create table export_files (
      export_id uuid not null,
      work_id uuid not null,
      media_id uuid not null,
      primary key (export_id, media_id),
      foreign key (work_id, export_id) references exports (work_id, id) on delete cascade,
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index export_files_media on export_files (media_id)`.execute(db);
  await sql`
    select watch_changes('exports'::regclass, 'exports',
      'select work_id as work, episode_id as episode from changed')`.execute(db);
}
