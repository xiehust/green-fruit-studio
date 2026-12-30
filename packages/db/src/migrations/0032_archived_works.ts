import { type Kysely, sql } from 'kysely';

/**
 * 归档和删除作品，见 ADR 0029。
 *
 * 归档的作品不能改，在数据库里拦：每张属于作品的表都调用 guard_work，写的那一条语句结束时锁住作品再看一眼，归档
 * 了就整个撤销。所以不管从哪个接口、哪个进程来，都绕不过去。锁是 for key share，写的人之间互不等待；归档时用 for
 * update，等正在写的都做完，之后再写的都看得到已经归档。
 *
 * 删除的作品，works 里那一行还在，只剩名字：花过的钱要对得上，没收到回答的“新建”再来一次也不会又建一部。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table works
      add column archived_at timestamptz,
      add column deleted_at timestamptz,
      add constraint works_deleted_after_archived check (deleted_at is null or archived_at is not null)
  `.execute(db);

  // touched 是这一条语句碰到的作品，refused 是其中归档之后不能这样写的。正在删的那一部由 studio.deleting 写明，
  // 只在那一个事务里有效。
  await sql`
    create function require_writable_work(touched uuid[], refused uuid[]) returns void
      language plpgsql as $$
    declare
      work record;
    begin
      if cardinality(touched) = 0 then return; end if;
      -- 正在升级，见 migrate.ts。
      if current_setting('studio.migrating', true) = 'on' then return; end if;
      for work in
        select id, archived_at, deleted_at from works where id = any(touched)
          order by id for key share
      loop
        continue when work.id::text = current_setting('studio.deleting', true);
        if work.deleted_at is not null then
          raise exception '这部作品已经删掉了' using errcode = 'GF002';
        end if;
        if work.archived_at is not null and work.id = any(refused) then
          raise exception '这部作品已归档' using errcode = 'GF001';
        end if;
      end loop;
    end $$`.execute(db);

  // 三个条件写明归档之后哪些行不能新加、不能改、不能删，默认全部不能；写 false 就是归档之后照样可以，例如后台收回
  // 已经付过钱的结果。改的条件里 was 是原来的一行，now 是改好的一行，这时表里要有 id。
  await sql`
    create function guard_work(
      target regclass, inserted text default 'true', updated text default 'true',
      deleted text default 'true'
    ) returns void language plpgsql as $guard$
    declare
      name text := 'guard_work_of_' || (select relname from pg_class where oid = target);
      check_rows text := $check$
        create function %I() returns trigger language plpgsql as $body$
        begin
          perform require_writable_work(
            array(select distinct work_id from changed where work_id is not null),
            array(select distinct now.work_id from %s where now.work_id is not null and (%s))
          );
          return null;
        end $body$
      $check$;
    begin
      execute format(check_rows, name || '_inserted', 'changed as now', inserted);
      execute format(check_rows, name || '_deleted', 'changed as now', deleted);
      execute format(check_rows, name || '_updated',
        case when updated in ('true', 'false') then 'changed as now'
          else 'before_rows as was join changed as now using (id)' end,
        updated);
      execute format($create$
        create trigger guard_work_inserted after insert on %1$s
          referencing new table as changed for each statement execute function %2$I();
        create trigger guard_work_deleted after delete on %1$s
          referencing old table as changed for each statement execute function %3$I();
        create trigger guard_work_updated after update on %1$s
          referencing old table as before_rows new table as changed
          for each statement execute function %4$I()
      $create$, target, name || '_inserted', name || '_deleted', name || '_updated');
    end $guard$`.execute(db);

  const guard = (
    table: string,
    { inserted = 'true', updated = 'true', deleted = 'true' }: Partial<Refused> = {},
  ) => sql`select guard_work(${table}::regclass, ${inserted}, ${updated}, ${deleted})`.execute(db);

  for (const table of [
    ...['characters', 'looks', 'locations', 'reference_images'],
    ...['approved_references', 'approved_reference_images', 'withdrawn_approvals'],
    ...['episodes', 'scenes', 'segments', 'shots', 'shot_cast', 'lines', 'shot_sources'],
    ...['scripts', 'script_episodes', 'rescripts'],
    ...['selections', 'accepted_changes', 'musics', 'final_cuts'],
  ]) {
    await guard(table);
  }

  // 不能再提交新的，还没交给供应商的不能交，停下的也不能确认接着交。别的都是收回结果、取消和结清。
  await guard('jobs', {
    updated: `(was.status = 'queued' and now.status = 'submitting')
      or (now.confirmed_key is not null and now.confirmed_key is distinct from was.confirmed_key)`,
  });
  // 拆剧本的回答是后台收回来的，由它建成第一版；之后的每一版都是人或者 agent 改的。
  await guard('breakdowns', { inserted: 'false' });
  await guard('breakdown_versions', { inserted: 'now.version > 1' });
  // 不能开始新的导出，正在做的做完。
  await guard('exports', { updated: 'false' });
  // 不能提新的，等着的也不能批准；撤回、不批准和作废可以。额度不能给，也不能改，只能收回。
  await guard('agent_approvals', { updated: `now.status = 'approved'` });
  await guard('agent_allowances', { updated: 'now.ended_at is null' });

  // 白模不能存新的，也不能换用哪一版。后台画视频、记下主人看过，可以。
  await guard('previzes', { updated: 'was.in_use is distinct from now.in_use' });

  // 归档之后照样要写的，原因见 packages/db/src/archive.ts。
  for (const table of [
    ...['character_names', 'media_files', 'job_events', 'job_files', 'job_answers'],
    ...['received_results', 'partial_breakdowns', 'heard_voices', 'export_files'],
    ...['dismissed_reminders', 'agent_activities'],
  ]) {
    await guard(table, { inserted: 'false', updated: 'false', deleted: 'false' });
  }

  // 作品自己的内容。归档和取回来都会改 archived_at，其余的归档之后不能改，也不能去掉这一行。
  await sql`
    create function refuse_archived_work() returns trigger language plpgsql as $$
    begin
      if old.id::text = current_setting('studio.deleting', true)
        or current_setting('studio.migrating', true) = 'on'
      then
        return case when tg_op = 'DELETE' then old else new end;
      end if;
      if old.deleted_at is not null then
        raise exception '这部作品已经删掉了' using errcode = 'GF002';
      end if;
      raise exception '这部作品已归档' using errcode = 'GF001';
    end $$`.execute(db);
  await sql`
    create trigger refuse_change_of_archived before update on works for each row
      when (old.archived_at is not null and (
        old.deleted_at is not null
        or to_jsonb(old) - 'archived_at' is distinct from to_jsonb(new) - 'archived_at'))
      execute function refuse_archived_work()`.execute(db);
  await sql`
    create trigger refuse_delete_of_archived before delete on works for each row
      when (old.archived_at is not null) execute function refuse_archived_work()`.execute(db);

  // 任务、定稿和剧本平常都删不掉。只有整部作品一起删时可以，而且必须已经归档。
  await sql`
    create or replace function refuse_change() returns trigger language plpgsql as $$
    begin
      if tg_op = 'DELETE' and tg_level = 'ROW'
        and to_jsonb(old) ->> 'work_id' = current_setting('studio.deleting', true)
        and exists (
          select from works where id::text = current_setting('studio.deleting', true)
            and archived_at is not null
        )
      then
        return old;
      end if;
      raise exception '% 的内容不可修改', tg_table_name using errcode = 'restrict_violation';
    end $$`.execute(db);

  // 已经删掉的作品花过的每一笔。只有种类、金额和时间，没有内容，这样每个月的花费照样对得上。
  await sql`
    create table deleted_costs (
      job_id uuid primary key,
      work_id uuid not null references works (id),
      kind text not null,
      model text not null,
      simulated boolean not null,
      cents integer not null check (cents >= 0),
      -- 花了钱、但模型没有填单价，算不出多少。
      unpriced boolean not null,
      created_at timestamptz not null
    )`.execute(db);
  await sql`create index deleted_costs_work on deleted_costs (work_id)`.execute(db);
  await guard('deleted_costs');
  await sql`
    create trigger refuse_change before update or delete on deleted_costs
      for each row execute function refuse_change()`.execute(db);

  // 记录已经删掉、文件还没有删完的。中途断电，下次启动接着删。
  await sql`
    create table files_to_remove (
      media_id uuid primary key,
      created_at timestamptz not null default now()
    )`.execute(db);
}

/** 归档之后，哪些行不能新加、不能改、不能删。 */
interface Refused {
  inserted: string;
  updated: string;
  deleted: string;
}
