import { type Kysely, sql } from 'kysely';

/** 主人给一部作品的额度：以内的，agent 提的那一份当场就算批准了。用掉多少每次从任务加总，不另外存。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table agent_allowances (
      id uuid primary key default uuidv7(),
      work_id uuid not null references works (id) on delete cascade,
      -- 一共多少分。只放开自己部署的模型时可以是 0。
      limit_cents integer not null check (limit_cents >= 0),
      -- 用自己部署的模型也不用问。
      includes_free boolean not null,
      -- 到什么时候为止，没有期限为 null。
      expires_at timestamptz,
      granted_by uuid not null references users (id),
      granted_at timestamptz not null default now(),
      -- 收回、换了一笔，或者恢复了备份。
      ended_at timestamptz,
      check (limit_cents > 0 or includes_free)
    )`.execute(db);
  await sql`
    create unique index agent_allowances_one_active on agent_allowances (work_id)
      where ended_at is null`.execute(db);
  await sql`
    create trigger refuse_change before update of work_id, granted_at
      on agent_allowances for each row execute function refuse_change()`.execute(db);
  // 收回了就不能再放开，要重新给一笔。
  await sql`
    create trigger refuse_change_after_end before update on agent_allowances
      for each row when (old.ended_at is not null) execute function refuse_change()`.execute(db);
  await sql`
    select watch_changes('agent_allowances'::regclass, 'agent',
      'select work_id as work, null as episode from changed')`.execute(db);

  await sql`
    alter table agent_approvals
      add column allowance_id uuid references agent_allowances (id),
      add constraint agent_approvals_from_allowance check (
        allowance_id is null or (status = 'approved' and kind = 'submit')
      )`.execute(db);
  await sql`create index agent_approvals_allowance on agent_approvals (allowance_id)`.execute(db);
}
