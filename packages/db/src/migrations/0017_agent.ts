import { type Kysely, sql } from 'kysely';

/** 外面的 agent：谁连过、做了什么、有没有被主人叫停。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table agent_sessions (
      id uuid primary key default uuidv7(),
      -- 它自己报的，例如 claude-code。只用来显示，不用来判断能做什么。
      client text not null check (client <> ''),
      client_version text not null,
      connected_at timestamptz not null default now(),
      ended_at timestamptz
    )`.execute(db);

  // 一步一行。和这一步写的内容在同一个事务里，所以有这一行就是做好了，没有就是没有做。
  // 只有没做成的，是撤销之后另外记的。
  await sql`
    create table agent_activities (
      -- 由连接的那一头产生。没收到回答时用同一个编号再问，不会做两次。
      id uuid primary key,
      session_id uuid not null references agent_sessions (id),
      -- 还没有作品的，例如新建作品没做成，为空。
      work_id uuid references works (id) on delete set null,
      episode_id uuid,
      tool text not null,
      status text not null check (status in ('done', 'failed', 'refused')),
      summary text not null check (summary <> ''),
      -- 主人的原话，由 agent 填。
      quote text not null,
      -- 网页上“去看”去哪里。
      target jsonb,
      -- 改之前和之后，给人看的。太久了会清空。
      changes jsonb not null default '[]',
      -- 怎样改回去。不能改回去的为空，太久了也会清空，这时 undo_expired 为真。
      undo jsonb,
      undo_expired boolean not null default false,
      undone_at timestamptz,
      undone_by uuid references users (id),
      -- 回答了什么。断线之后再问时，照样回答。太久了会清空。
      answer text not null,
      created_at timestamptz not null default clock_timestamp(),
      check ((undone_at is null) = (undone_by is null)),
      check (undone_at is null or status = 'done')
    )`.execute(db);
  await sql`create index agent_activities_work on agent_activities (work_id, created_at)`.execute(
    db,
  );
  await sql`create index agent_activities_time on agent_activities (created_at)`.execute(db);

  // 只有一行。agent 的每一步都先锁住它，所以点了“让它停下”之后，正在做的做完，新的开始不了。
  await sql`
    create table agent_control (
      only_row boolean primary key default true check (only_row),
      stopped_at timestamptz,
      stopped_by uuid references users (id),
      check ((stopped_at is null) = (stopped_by is null))
    )`.execute(db);
  await sql`insert into agent_control default values`.execute(db);

  // agent 拆的剧本也是一个拆分任务：没有请模型，花费是 0，和自己上传的录音一样。
  await sql`
    alter table jobs
      add column agent_activity_id uuid,
      drop constraint jobs_belongs_check,
      add constraint jobs_belongs_check check (
        case
          when kind = 'breakdown'
            then script_episode_id is not null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
              and case
                when text_model_id is not null then not simulated
                else simulated or (agent_activity_id is not null and estimated_cents = 0)
              end
              and status in ('queued', 'submitting', 'succeeded', 'failed', 'cancelled')
          when kind in ('image', 'image_prompt')
            then script_episode_id is null and shot_number is null
              and segment_id is null and shot_id is null and line_id is null
          else script_episode_id is null and text_model_id is null and shot_number is not null
        end
      ),
      add foreign key (agent_activity_id) references agent_activities (id)`.execute(db);
  await sql`
    create trigger refuse_change_of_agent before update of agent_activity_id
      on jobs for each row execute function refuse_change()`.execute(db);

  // 告诉打开着的网页有变化。只说哪部作品、哪一集，内容由网页自己来读。
  await sql`
    create function notify_agent_change() returns trigger language plpgsql as $$
    declare
      changed jsonb := to_jsonb(new);
    begin
      perform pg_notify('changes', json_build_object(
        'work', changed ->> 'work_id',
        'episode', changed ->> 'episode_id',
        'kind', 'agent'
      )::text);
      return null;
    end $$`.execute(db);
  for (const table of ['agent_sessions', 'agent_activities', 'agent_control']) {
    await sql`
      create trigger notify_agent_change after insert or update on ${sql.table(table)}
        for each row execute function notify_agent_change()`.execute(db);
  }
}
