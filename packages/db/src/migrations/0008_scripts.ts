import { type Kysely, sql } from 'kysely';

/** 导入的剧本、拆分任务和拆分稿。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table scripts (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      name text not null,
      format text not null check (format in ('paste', 'txt', 'md', 'docx')),
      content text not null check (content <> ''),
      notes text[] not null,
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      unique (work_id, id)
    )`.execute(db);
  await sql`
    create table script_episodes (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      script_id uuid not null,
      position integer not null check (position > 0),
      title text not null,
      paragraphs jsonb not null
        check (jsonb_typeof(paragraphs) = 'array' and jsonb_array_length(paragraphs) > 0),
      unique (work_id, id),
      unique (script_id, position),
      foreign key (work_id, script_id) references scripts (work_id, id)
    )`.execute(db);

  // 拆分剧本也是生成任务，记在同一张表里，但不属于任何镜头。它一次请求就有结果，也不用人去查
  // 供应商，所以没有“状态不明”和下载这几步。
  await sql`
    alter table jobs
      drop constraint jobs_kind_check,
      add constraint jobs_kind_check check (kind in ('video', 'speech', 'breakdown')),
      alter column shot_number drop not null,
      add column script_episode_id uuid,
      -- 用过的模型只能停用，不能删除。模拟的不是主人设置的模型，为空。
      add column text_model_id uuid references text_models (id),
      add column usage jsonb,
      add column received_chars integer not null default 0 check (received_chars >= 0),
      add constraint jobs_breakdown_check check (
        case when kind = 'breakdown'
          then script_episode_id is not null and shot_number is null
            and segment_id is null and shot_id is null and line_id is null
            and (text_model_id is null) = simulated
            and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      ),
      add foreign key (work_id, script_episode_id) references script_episodes (work_id, id)
  `.execute(db);
  await sql`create index jobs_script_episode on jobs (script_episode_id)`.execute(db);
  await sql`create index jobs_text_model on jobs (text_model_id)`.execute(db);
  // 一集同时只拆一次，避免两个页面各点一次就花两份钱。
  await sql`
    create unique index jobs_one_pending_breakdown_per_episode on jobs (script_episode_id)
      where kind = 'breakdown' and status in ('queued', 'submitting')`.execute(db);
  await sql`drop trigger refuse_change on jobs`.execute(db);
  await sql`
    create trigger refuse_change
      before delete or update of
        request_id, request_item, work_id, kind, model, model_label, simulated, shot_number,
        script_episode_id, text_model_id, input, estimated_cents, created_by, created_at
      on jobs for each row execute function refuse_change()`.execute(db);

  await sql`
    create table job_answers (
      job_id uuid not null,
      work_id uuid not null,
      number integer not null check (number > 0),
      raw text not null,
      -- 解析出来的 JSON，写成文字，因为 jsonb 存不了空字符。不是合法 JSON 时为空。
      value text,
      problems jsonb not null,
      -- 不能再问的原因：没有正常写完，或者程序核对不了。只是不合格时为空。
      failure text,
      -- 供应商给的这一次的用量，没有给就为空。
      usage jsonb,
      created_at timestamptz not null default clock_timestamp(),
      primary key (job_id, number),
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);

  await sql`
    create table breakdowns (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      script_episode_id uuid not null,
      job_id uuid not null unique,
      problems jsonb not null,
      version integer not null default 1,
      save_id uuid not null,
      episode_id uuid,
      confirm_request_id uuid unique,
      confirmed_by uuid references users (id),
      confirmed_at timestamptz,
      created_at timestamptz not null default now(),
      unique (work_id, id),
      check ((confirmed_at is null) = (confirm_request_id is null)),
      check ((confirmed_at is null) = (confirmed_by is null)),
      check (episode_id is null or confirmed_at is not null),
      foreign key (work_id, script_episode_id) references script_episodes (work_id, id),
      foreign key (work_id, job_id) references jobs (work_id, id),
      foreign key (work_id, episode_id) references episodes (work_id, id)
        on delete set null (episode_id)
    )`.execute(db);
  await sql`create index breakdowns_script_episode on breakdowns (script_episode_id)`.execute(db);
  await sql`create index breakdowns_episode on breakdowns (episode_id)`.execute(db);
  await sql`
    create table breakdown_versions (
      breakdown_id uuid not null,
      work_id uuid not null,
      version integer not null check (version > 0),
      save_id uuid not null,
      label text not null,
      content jsonb not null,
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      primary key (breakdown_id, version),
      foreign key (work_id, breakdown_id) references breakdowns (work_id, id)
    )`.execute(db);
  // 当前版本必须存在。推迟到提交时检查，因为拆分稿和它的第一版是先后写入的。
  await sql`
    alter table breakdowns add foreign key (id, version)
      references breakdown_versions (breakdown_id, version) deferrable initially deferred
  `.execute(db);

  await sql`
    create table shot_sources (
      shot_id uuid primary key,
      work_id uuid not null,
      breakdown_id uuid not null,
      paragraphs integer[] not null,
      lines jsonb not null,
      foreign key (work_id, shot_id) references shots (work_id, id) on delete cascade,
      foreign key (work_id, breakdown_id) references breakdowns (work_id, id)
    )`.execute(db);
  await sql`create index shot_sources_breakdown on shot_sources (breakdown_id)`.execute(db);

  // 原文、模型的回答和拆分稿的每一版，写入后都不能改，也不能删。
  for (const table of ['scripts', 'script_episodes', 'job_answers', 'breakdown_versions']) {
    await sql`
      create trigger refuse_change before update or delete on ${sql.table(table)}
        for each row execute function refuse_change()`.execute(db);
    await sql`
      create trigger refuse_truncate before truncate on ${sql.table(table)}
        for each statement execute function refuse_change()`.execute(db);
  }
  // 出处跟着镜头一起删除，但不能改。拆分稿只有版本和确认的结果会变。
  await sql`
    create trigger refuse_change before update on shot_sources
      for each row execute function refuse_change()`.execute(db);
  await sql`
    create trigger refuse_change
      before delete or update of id, work_id, script_episode_id, job_id, problems, created_at
      on breakdowns for each row execute function refuse_change()`.execute(db);
}
