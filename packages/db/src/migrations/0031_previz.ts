import { type Kysely, sql } from 'kysely';

/**
 * 白模：一个生成段的 3D 小人动画，见 ADR 0028。改一次就是新的一版，写好之后只有“用不用它”和做视频的结果会变。
 *
 * track_id 是算好的每一帧，网页照着它画；video_id 是后台画好的 MP4，发给视频模型的就是它。
 *
 * 段删掉时留着，只断开：换剧本能撤销，撤销时要接回来。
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
          when content_type in ('application/zip', 'application/x-previz')
            then width is null and height is null and duration_ms is null
          else false
        end
      )`.execute(db);
  await sql`
    create table previzes (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      segment_id uuid,
      -- 这一段的第几版，从 1 开始。
      number integer not null check (number > 0),
      in_use boolean not null default true,
      -- 主人看过：agent 带他来看过，或者他自己换过。这样的一直留着，不当作草稿清掉。
      seen boolean not null default false,
      code text not null check (code <> ''),
      -- 照着哪几个镜头、各从几毫秒到几毫秒做的。
      shots jsonb not null check (jsonb_typeof(shots) = 'array'),
      people jsonb not null check (jsonb_typeof(people) = 'array'),
      beats jsonb not null check (jsonb_typeof(beats) = 'array'),
      track_id uuid not null,
      video_id uuid,
      -- 做视频试过几次，和没有做成的原因。
      attempts integer not null default 0,
      problem text not null default '',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (work_id, id),
      unique (segment_id, number),
      foreign key (work_id, segment_id) references segments (work_id, id)
        on delete set null (segment_id),
      foreign key (work_id, track_id) references media_files (work_id, id),
      foreign key (work_id, video_id) references media_files (work_id, id)
    )`.execute(db);
  // 一段最多用着一版。
  await sql`create unique index previzes_in_use on previzes (segment_id) where in_use`.execute(db);
  await sql`create index previzes_work on previzes (work_id)`.execute(db);
  await sql`create index previzes_track on previzes (track_id)`.execute(db);
  await sql`create index previzes_video on previzes (video_id)`.execute(db);
  // 后台找还没有做成视频的。只画正在用的。
  await sql`
    create index previzes_unrendered on previzes (created_at)
      where video_id is null and in_use`.execute(db);
  // 后台做视频不算主人改过。
  await sql`
    create trigger set_updated_at before update on previzes
      for each row when (old.in_use is distinct from new.in_use)
      execute function set_updated_at()`.execute(db);
  await sql`
    select watch_changes('previzes'::regclass, 'shots',
      'select changed.work_id as work, scenes.episode_id as episode
        from changed join segments on segments.id = changed.segment_id
          join scenes on scenes.id = segments.scene_id', '{attempts,seen}')`.execute(db);
}
