import { type Kysely, sql } from 'kysely';

/** agent 要做真实的事，先存一份等主人批准。批准和提交在同一个事务里，见 apps/api/src/approvals.ts。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table agent_approvals (
      id uuid primary key default uuidv7(),
      -- 作品没有了，等着批准的也就没有了。批准过的有任务，作品删不掉。
      work_id uuid not null references works (id) on delete cascade,
      -- agent 的哪一步提的，主人的原话记在那里。
      activity_id uuid not null references agent_activities (id),
      kind text not null check (kind in ('submit', 'retry', 'resume', 'cancel')),
      -- 批准之后原样发出去的几个请求，由服务器拼好，agent 写不了。类型见 approvals.ts 的 Request。
      requests jsonb not null check (jsonb_typeof(requests) = 'array'),
      -- 动的是哪几样，例如 segment:编号。同一样再提一份时，前一份作废。
      targets text[] not null check (targets <> '{}'),
      -- 给人看的每一项，类型见 @green-fruit/shared 的 ApprovalItem，和点开看的提示词、定稿和台词。
      items jsonb not null,
      details jsonb not null,
      -- 真实的一共多少分。不收钱的是 0。
      cents integer not null check (cents >= 0),
      fingerprint text not null,
      status text not null default 'pending'
        check (status in ('pending', 'approved', 'declined', 'withdrawn', 'void')),
      -- 主人为什么不批准，或者为什么作废。
      reason text not null default '',
      -- 因为恢复备份作废的：备份之后可能已经批准过、做过、花过钱，这里看不出来。
      maybe_done boolean not null default false,
      decided_by uuid references users (id),
      decided_at timestamptz,
      created_at timestamptz not null default now(),
      expires_at timestamptz not null default now() + interval '24 hours',
      check (status = 'void' or not maybe_done),
      check ((status = 'pending') = (decided_at is null)),
      check ((status in ('approved', 'declined')) = (decided_by is not null))
    )`.execute(db);
  await sql`create index agent_approvals_work on agent_approvals (work_id, created_at)`.execute(db);
  // 提出来之后内容不能再改，决定了也不能反悔：批准过的变回等着批准，就会再交一次。
  await sql`
    create trigger refuse_change before update of
        work_id, activity_id, kind, requests, targets, items, details, cents, fingerprint,
        created_at, expires_at
      on agent_approvals for each row execute function refuse_change()`.execute(db);
  await sql`
    create trigger refuse_second_decision before update on agent_approvals
      for each row when (old.status <> 'pending') execute function refuse_change()`.execute(db);
  await sql`
    select watch_changes('agent_approvals'::regclass, 'agent',
      'select work_id as work, null as episode from changed')`.execute(db);

  // 最后一道：agent 提的真实任务，没有主人批准就写不进去，不管从哪里来。它自己拆的剧本没有花钱，不算。
  await sql`
    alter table jobs
      add column approval_id uuid references agent_approvals (id),
      add constraint jobs_agent_needs_approval check (
        simulated or agent_activity_id is null or approval_id is not null
        or (kind = 'breakdown' and text_model_id is null and estimated_cents = 0)
      ),
      add constraint jobs_approval_of_agent check (
        approval_id is null or agent_activity_id is not null
      )`.execute(db);
  await sql`create index jobs_approval on jobs (approval_id)`.execute(db);
  await sql`
    create trigger refuse_change_of_approval before update of approval_id
      on jobs for each row execute function refuse_change()`.execute(db);
}
