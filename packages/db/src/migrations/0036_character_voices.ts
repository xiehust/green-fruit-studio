import { type Kysely, sql } from 'kysely';

/**
 * 角色的标准音，和照它重说的台词，见 ADR 0031。
 *
 * 重说的仍是任务表里的 sound，多记一个 speaker_id：这一条是谁的声音。几个人的由后台接成一条，存在 revoicings。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 做好之后不改，只有定稿这一下。换一段就是新的一行，以前用过的留着。
  await sql`
    create table reference_voices (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      character_id uuid not null,
      media_id uuid not null,
      -- 从哪里来：{"kind": "sample", "voiceId": …} 或 {"kind": "takes", "jobIds": […]}。
      source jsonb not null check (source ->> 'kind' in ('sample', 'takes')),
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      approved_by uuid references users (id),
      approved_at timestamptz,
      check ((approved_by is null) = (approved_at is null)),
      foreign key (work_id, character_id) references characters (work_id, id) on delete cascade,
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index reference_voices_character on reference_voices (character_id)`.execute(db);
  await sql`create index reference_voices_media on reference_voices (media_id)`.execute(db);
  await sql`
    select watch_changes('reference_voices'::regclass, 'settings',
      'select work_id as work, null as episode from changed')`.execute(db);
  await sql`select guard_work('reference_voices'::regclass)`.execute(db);

  await sql`
    alter table jobs
      add column speaker_id uuid,
      add foreign key (work_id, speaker_id) references characters (work_id, id),
      add constraint jobs_speaker_check check (speaker_id is null or source_job_id is not null)
  `.execute(db);
  await sql`
    create trigger refuse_change_of_speaker before update of speaker_id
      on jobs for each row execute function refuse_change()`.execute(db);
  // 同一个视频，现场声只做一条，每个人的重说也各只做一条。
  await sql`drop index jobs_one_pending_sound`.execute(db);
  await sql`
    create unique index jobs_one_pending_sound
      on jobs (coalesce(source_job_id, location_id), speaker_id) nulls not distinct
      where kind = 'sound' and status in
        ('queued', 'submitting', 'submitted', 'unknown', 'downloading', 'download_failed')`.execute(
    db,
  );
  await sql`
    create index jobs_speaker on jobs (speaker_id) where speaker_id is not null`.execute(db);

  // 听写和相似度。没有核对的为 null，之后有了模型会补上。
  await sql`
    alter table heard_voices
      add column speech jsonb check (jsonb_typeof(speech) = 'object')`.execute(db);

  await sql`
    create table revoicings (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      source_job_id uuid not null,
      -- 用了哪几条重说的，每人一条，照开口的先后。
      take_ids uuid[] not null check (cardinality(take_ids) > 0),
      media_id uuid not null,
      lines jsonb not null check (jsonb_typeof(lines) = 'array'),
      created_at timestamptz not null default now(),
      unique (source_job_id, take_ids),
      foreign key (work_id, source_job_id) references jobs (work_id, id),
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index revoicings_media on revoicings (media_id)`.execute(db);
  await sql`create index revoicings_work on revoicings (work_id)`.execute(db);
  await sql`
    select watch_changes('revoicings'::regclass, 'jobs', ${`
      select jobs.work_id as work, scenes.episode_id as episode from jobs
        left join segments on segments.id = jobs.segment_id
        left join scenes on scenes.id = segments.scene_id
        where jobs.id in (select source_job_id from changed)`})`.execute(db);
  // 后台从收回来的结果里接成的，归档之后照样写。
  await sql`select guard_work('revoicings'::regclass, 'false', 'false', 'false')`.execute(db);
}
