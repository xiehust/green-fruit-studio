import { type Kysely, sql } from 'kysely';

/** 生成任务、费用、音视频文件，以及模拟厂商自己的记录。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 媒体文件除了图片，也可以是音频和视频。各有各的必填项。
  await sql`
    alter table media_files
      drop constraint media_files_content_type_check,
      alter column width drop not null,
      alter column height drop not null,
      add column duration_ms integer check (duration_ms > 0),
      -- 由另一个文件处理得到，例如转正、缩小后的图片。同样的处理只留一份。
      add column derived_from uuid,
      add column derived_as text,
      add constraint media_files_kind_check check (
        case
          when content_type in ('image/png', 'image/jpeg', 'image/webp')
            then width is not null and height is not null and duration_ms is null
          when content_type in ('audio/wav', 'audio/mpeg')
            then width is null and height is null and duration_ms is not null
          when content_type = 'video/mp4'
            then width is not null and height is not null and duration_ms is not null
          else false
        end
      ),
      add check ((derived_from is null) = (derived_as is null)),
      add constraint media_files_derived_unique unique (derived_from, derived_as),
      add foreign key (work_id, derived_from) references media_files (work_id, id)
  `.execute(db);

  await sql`alter table segments add unique (work_id, id)`.execute(db);
  await sql`
    create table jobs (
      id uuid primary key default uuidv7(),
      -- 一次提交可以有几句配音，用 request_item 区分，重复提交时每句都只有一个任务。
      request_id uuid not null,
      request_item text not null,
      work_id uuid not null references works (id),
      kind text not null check (kind in ('video', 'speech')),
      model text not null,
      model_label text not null,
      simulated boolean not null,
      -- 删除镜头或台词后变成空，任务、花费和结果都留着。
      segment_id uuid,
      shot_id uuid,
      line_id uuid,
      shot_number integer not null,
      input jsonb not null,
      estimated_cents integer not null check (estimated_cents >= 0),
      cost_cents integer not null check (cost_cents >= 0),
      cost_state text not null check (cost_state in ('reserved', 'settled', 'released')),
      status text not null check (status in
        ('queued', 'submitting', 'submitted', 'unknown', 'downloading', 'download_failed',
         'succeeded', 'failed', 'cancelled')),
      problem text not null default '',
      provider_job_id text,
      provider_status text check (provider_status in ('queued', 'running')),
      cancel_requested_at timestamptz,
      attempts integer not null default 0,
      next_attempt_at timestamptz not null default now(),
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      constraint jobs_request_unique unique (request_id, request_item),
      constraint jobs_provider_job_unique unique (model, simulated, provider_job_id),
      unique (work_id, id),
      check (cost_state <> 'released' or cost_cents = 0),
      -- 费用和状态对得上：没有结果之前一直占用，拿到结果就结算，没花钱的释放。
      constraint jobs_cost_matches_status check (
        case
          when status in ('queued', 'submitting', 'submitted', 'unknown') then cost_state = 'reserved'
          when status in ('downloading', 'download_failed', 'succeeded') then cost_state = 'settled'
          when status = 'cancelled' then cost_state = 'released'
          else cost_state in ('settled', 'released')
        end
      ),
      -- 视频要靠编号查询和下载。配音没有编号，结果直接存在 received_results 里。
      check (kind <> 'video' or status not in ('submitted', 'downloading', 'download_failed')
        or provider_job_id is not null),
      foreign key (work_id, segment_id) references segments (work_id, id)
        on delete set null (segment_id),
      foreign key (work_id, shot_id) references shots (work_id, id) on delete set null (shot_id),
      foreign key (work_id, line_id) references lines (work_id, id) on delete set null (line_id)
    )`.execute(db);
  await sql`create index jobs_shot on jobs (shot_id)`.execute(db);
  await sql`create index jobs_segment on jobs (segment_id)`.execute(db);
  await sql`create index jobs_line on jobs (line_id)`.execute(db);
  // 一句台词同时只能有一次还没有结束的配音，避免两个页面各点一次就花两份钱。
  // 已经付了钱、还没保存好的也算。
  await sql`
    create unique index jobs_one_pending_speech_per_line on jobs (line_id)
      where kind = 'speech' and status in
        ('queued', 'submitting', 'unknown', 'downloading', 'download_failed')`.execute(db);
  await sql`
    create index jobs_unfinished on jobs (next_attempt_at)
      where status in ('queued', 'submitting', 'submitted', 'downloading')`.execute(db);

  // 任务经过的每一步，包括人做的决定。只能追加。
  await sql`
    create table job_events (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      job_id uuid not null,
      status text not null,
      message text not null,
      user_id uuid references users (id),
      created_at timestamptz not null default clock_timestamp(),
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);
  await sql`create index job_events_job on job_events (job_id)`.execute(db);

  // 实际发给厂商的素材，按发送的顺序；以及下载回来的结果。
  await sql`
    create table job_files (
      work_id uuid not null,
      job_id uuid not null,
      role text not null check (role in ('material', 'result')),
      position integer not null check (position > 0),
      media_id uuid not null,
      primary key (job_id, role, position),
      check (role <> 'result' or position = 1),
      foreign key (work_id, job_id) references jobs (work_id, id),
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index job_files_media on job_files (media_id)`.execute(db);

  // 已经付了钱、还没有保存好的结果，先原样留在这里，保存成功后删掉。没有编号、不能再向厂商取的，
  // 内容直接存进数据库，连同厂商说的时长。没有通过检查的文件也留着给人看，media_id 是它的存储名，
  // info 是类型、尺寸和能播放的时长，打不开时为空。
  await sql`
    create table received_results (
      job_id uuid primary key,
      work_id uuid not null,
      content bytea,
      expected_ms integer,
      media_id uuid,
      info jsonb,
      problem text not null default '',
      created_at timestamptz not null default now(),
      check (content is not null or media_id is not null),
      check (info is null or media_id is not null),
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);

  // 任务不能删除。提交时的内容和报价、经过的步骤、用过的文件，写入后都不能改。
  await sql`
    create trigger refuse_change
      before delete or update of
        request_id, request_item, work_id, kind, model, model_label, simulated, shot_number,
        input, estimated_cents, created_by, created_at
      on jobs for each row execute function refuse_change()`.execute(db);
  for (const table of ['job_events', 'job_files']) {
    await sql`
      create trigger refuse_change before update or delete on ${sql.table(table)}
        for each row execute function refuse_change()`.execute(db);
  }
  for (const table of ['jobs', 'job_events', 'job_files']) {
    await sql`
      create trigger refuse_truncate before truncate on ${sql.table(table)}
        for each statement execute function refuse_change()`.execute(db);
  }

  // 模拟厂商收到的请求。它代表外部的服务，只有模拟模型读写，和任务表没有引用关系。
  await sql`
    create table simulated_requests (
      id text primary key,
      kind text not null check (kind in ('video', 'speech')),
      scenario text not null,
      payload jsonb not null,
      queries integer not null default 0,
      downloads integer not null default 0,
      cancelled_at timestamptz,
      received_at timestamptz not null default clock_timestamp()
    )`.execute(db);
}
