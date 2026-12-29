import { type Kysely, sql } from 'kysely';

/**
 * 网页上看得到的内容一变，就往频道 changes 发一条通知，写明是哪部作品、哪一集、哪一类，不带内容：
 * {"work": 编号或 null, "episode": 编号或 null, "kind": 哪一类}。不知道是哪一集的写 null，表示整部作品；
 * 和作品无关的（模型、成员）两样都是 null。事务提交之后才发出去，撤销的不发。
 *
 * 触发器都是整条语句一次，不是一行一次；同一个事务里一样的通知，PostgreSQL 只发一条。所以一次改很多行也只有
 * 几条。
 *
 * 以后新加的表，在自己的迁移里调用 watch_changes，照着下面写；网页上看不到的，写进
 * packages/db/src/changes.ts 的 NOT_WATCHED。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // places 是一段查询，从 changed（改了的那些行）查出每一行的作品和集，列名写成 work 和 episode。
  // unseen 是网页上看不到的列，只改了它们的不发。
  await sql`
    create function watch_changes(
      target regclass, kind text, places text, unseen text[] default '{}'
    ) returns void language plpgsql as $watch$
    declare
      name text := (select relname from pg_class where oid = target);
      -- 太多时合起来说：超过 20 集就说整部作品，超过 20 部就说全部。
      send text := $send$
        places as materialized (select distinct work::text, episode::text from (%s) as place),
        few as (
          select work, episode from places where (select count(*) from places) <= 20
          union
          select work, null from places where (select count(*) from places) > 20
        )
        select pg_notify('changes',
          json_build_object('work', work, 'episode', episode, 'kind', %L::text)::text)
        from (
          select work, episode from few where (select count(*) from few) <= 20
          union
          select null, null from few where (select count(*) from few) > 20
        ) as one
      $send$;
    begin
      execute format($create$
        create function %I() returns trigger language plpgsql as $body$
        begin
          perform 1 from (with %s) as sent;
          return null;
        end $body$
      $create$, 'notify_' || name, format(send, places, kind));
      execute format($create$
        create function %I() returns trigger language plpgsql as $body$
        begin
          perform 1 from (with changed as (%s), %s) as sent;
          return null;
        end $body$
      $create$, 'notify_' || name || '_updated',
        case when unseen = '{}' then
          'select * from before_rows union all select * from after_rows'
        else format($seen$
          select one.* from before_rows as was join after_rows as became using (id)
            cross join lateral (select was.* union all select became.*) as one
            where to_jsonb(was) - %1$L::text[] is distinct from to_jsonb(became) - %1$L::text[]
        $seen$, unseen) end,
        format(send, places, kind));
      execute format($create$
        create trigger notify_inserted after insert on %1$s
          referencing new table as changed for each statement execute function %2$I();
        create trigger notify_deleted after delete on %1$s
          referencing old table as changed for each statement execute function %2$I();
        create trigger notify_updated after update on %1$s
          referencing old table as before_rows new table as after_rows
          for each statement execute function %3$I()
      $create$, target, 'notify_' || name, 'notify_' || name || '_updated');
    end $watch$`.execute(db);

  const watch = (table: string, kind: string, places: string, unseen: string[] = []) =>
    sql`select watch_changes(${table}::regclass, ${kind}, ${places}, ${unseen}::text[])`.execute(
      db,
    );
  const ofWork = 'select work_id as work, null as episode from changed';
  const ofStudio = 'select null as work, null as episode from changed';

  await watch('works', 'works', 'select id as work, null as episode from changed');
  for (const table of [
    'characters',
    'looks',
    'locations',
    'reference_images',
    'approved_references',
    'approved_reference_images',
  ]) {
    await watch(table, 'settings', ofWork);
  }

  await watch('episodes', 'episodes', 'select work_id as work, id as episode from changed');
  await watch('scenes', 'shots', 'select work_id as work, episode_id as episode from changed');
  for (const table of ['segments', 'shots']) {
    await watch(
      table,
      'shots',
      `select changed.work_id as work, scenes.episode_id as episode
        from changed left join scenes on scenes.id = changed.scene_id`,
    );
  }
  // 镜头已经删掉时查不到是哪一集，不用发：删镜头的那一条语句自己会发。
  for (const table of ['shot_cast', 'lines', 'shot_sources']) {
    await watch(
      table,
      'shots',
      `select changed.work_id as work, scenes.episode_id as episode
        from changed join shots on shots.id = changed.shot_id join scenes on scenes.id = shots.scene_id`,
    );
  }

  // 不属于镜头的任务（拆剧本、出图），集都是 null。
  const ofJob = (jobs: string) => `
    select ${jobs}.work_id as work, scenes.episode_id as episode from ${jobs}
      left join segments on segments.id = ${jobs}.segment_id
      left join shots on shots.id = ${jobs}.shot_id
      left join scenes on scenes.id = coalesce(segments.scene_id, shots.scene_id)`;
  await watch('jobs', 'jobs', ofJob('changed'), [
    'next_attempt_at',
    'resubmit_until',
    'vendor_account',
    'confirmed_key',
    'refused_since',
    'stalled_since',
    'missing_times',
  ]);
  for (const table of ['job_events', 'job_files', 'job_answers', 'received_results']) {
    await watch(table, 'jobs', `${ofJob('jobs')} where jobs.id in (select job_id from changed)`);
  }
  await watch(
    'accepted_changes',
    'choices',
    `${ofJob('jobs')} where jobs.id in (select job_id from changed)`,
  );
  // 和 shot_cast 一样：段或台词删掉时，由删它们的那一条发。
  await watch(
    'selections',
    'choices',
    `select changed.work_id as work, scenes.episode_id as episode from changed
      left join segments on segments.id = changed.segment_id
      left join lines on lines.id = changed.line_id
      left join shots on shots.id = lines.shot_id
      join scenes on scenes.id = coalesce(segments.scene_id, shots.scene_id)`,
  );
  await watch('dismissed_reminders', 'reminders', ofWork);

  for (const table of [
    'scripts',
    'script_episodes',
    'breakdowns',
    'breakdown_versions',
    'partial_breakdowns',
  ]) {
    await watch(table, 'scripts', ofWork);
  }
  await watch('rescripts', 'scripts', 'select work_id as work, episode_id as episode from changed');

  for (const table of ['providers', 'text_models', 'purpose_models', 'video_default']) {
    await watch(table, 'models', ofStudio);
  }
  await watch('users', 'members', ofStudio);
  // 只给接口服务用：退出登录之后，马上断开那个人的连接。每个请求都会延长会话，所以只在删掉时发。
  await watch('sessions', 'sessions', ofStudio);
  await sql`drop trigger notify_inserted on sessions`.execute(db);
  await sql`drop trigger notify_updated on sessions`.execute(db);
  await sql`drop function notify_sessions_updated()`.execute(db);
}
