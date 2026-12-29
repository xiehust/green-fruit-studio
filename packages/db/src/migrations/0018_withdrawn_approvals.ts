import { type Kysely, sql } from 'kysely';

/**
 * 撤回定稿。定稿写入之后不能改也不能删，所以撤回是另外记一笔：现在用的是没有撤回的里面最新的一版。用它生成过的
 * 不能撤回，由程序检查。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table withdrawn_approvals (
      approved_id uuid primary key,
      work_id uuid not null,
      withdrawn_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      foreign key (work_id, approved_id) references approved_references (work_id, id)
    )`.execute(db);
  await sql`
    create trigger refuse_change before update or delete on withdrawn_approvals
      for each row execute function refuse_change()`.execute(db);
  await sql`
    create trigger refuse_truncate before truncate on withdrawn_approvals
      for each statement execute function refuse_change()`.execute(db);
  // 没有撤回的定稿。要“现在的定稿”时读它，不直接读 approved_references。
  await sql`
    create view standing_approvals as
      select * from approved_references as approved
      where not exists (select from withdrawn_approvals where approved_id = approved.id)
  `.execute(db);
  // 和定稿一样，变了要告诉打开着的网页，见 0017_agent。
  await sql`
    create function notify_withdrawn_approval() returns trigger language plpgsql as $$
    begin
      perform pg_notify('changes',
        json_build_object('work', new.work_id, 'episode', null, 'kind', 'settings')::text);
      return null;
    end $$`.execute(db);
  await sql`
    create trigger notify_inserted after insert on withdrawn_approvals
      for each row execute function notify_withdrawn_approval()`.execute(db);
}
