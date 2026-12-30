import { type Kysely, sql } from 'kysely';

/**
 * 真的生成的视频里，每句台词实际几时开口、几时说完，和我们的录音有多像。都由后台从文件里比出来，删掉也能重新算。
 * sound_id 是从视频里单独取出来的声音，预演时用声卡的时钟放它。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table heard_voices (
      job_id uuid primary key,
      work_id uuid not null,
      version integer not null check (version > 0),
      sound_id uuid,
      lines jsonb not null check (jsonb_typeof(lines) = 'array'),
      extra_ms integer not null default 0 check (extra_ms >= 0),
      problem text not null default '',
      created_at timestamptz not null default now(),
      foreign key (work_id, job_id) references jobs (work_id, id),
      foreign key (work_id, sound_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`create index heard_voices_sound on heard_voices (sound_id)`.execute(db);
  await sql`
    select watch_changes('heard_voices'::regclass, 'jobs', ${`
      select jobs.work_id as work, scenes.episode_id as episode from jobs
        left join segments on segments.id = jobs.segment_id
        left join scenes on scenes.id = segments.scene_id
        where jobs.id in (select job_id from changed)`})`.execute(db);
}
