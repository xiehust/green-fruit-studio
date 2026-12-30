import type { Database } from '@green-fruit/db';
import { removeIfUnreferenced } from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import { isSameWorkName, type WorkContents } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { lockAlone } from './archive.ts';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { noSpending, readSpendingByWork } from './home.ts';

/*
 * 删除整部作品，见 ADR 0029。记录在一个事务里全部删掉，只留下 works 里的那一行名字和 deleted_costs 里花过的钱；文件
 * 在那之后才删，还没删完的记在 files_to_remove 里，断电之后启动时接着删。
 */

/**
 * 做好的试听全部作品共用，别处还要听，再做一次又要花钱，所以跟着那一行留下来：任务、记录和声音文件都不删，花费也
 * 还算在任务里。
 */
const keptSamples = (workId: string) => sql`(
  select id from jobs where work_id = ${workId} and kind = 'voice_sample' and status = 'succeeded')`;
const keptFiles = (workId: string) => sql`(
  select media_id from job_files where job_id in ${keptSamples(workId)})`;

/** 删之前给主人看的：里面有什么，占多大地方，现在能不能删。 */
export const readContents = (db: Kysely<Database>, workId: string): Promise<WorkContents> =>
  readConsistently(db, async (snapshot) => {
    const { rows } = await sql<Omit<WorkContents, 'spending' | 'blocked'> & { archived: boolean }>`
      select id, name, archived_at is not null as archived,
        (select count(*)::int from episodes where work_id = works.id) as episodes,
        (select count(*)::int from shots where work_id = works.id) as shots,
        (select count(*)::int from characters where work_id = works.id) as characters,
        (select count(*)::int from locations where work_id = works.id) as locations,
        (select count(*)::int from jobs
          where work_id = works.id and kind = 'video' and status = 'succeeded') as videos,
        (select count(*)::int from jobs
          where work_id = works.id and status = 'queued' and not simulated) as unsent,
        file.files, file.bytes
      from works cross join lateral (
        select count(*)::int as files, coalesce(sum(byte_size), 0)::float8 as bytes
          from media_files where work_id = works.id and id not in ${keptFiles(workId)}
      ) as file
      where id = ${workId} and deleted_at is null`.execute(snapshot);
    const [row] = rows;
    if (!row) throw new ApiError(404, 'not_found', '没有这部作品，可能已经删掉了');
    const { archived, ...contents } = row;
    return {
      ...contents,
      spending: (await readSpendingByWork(snapshot)).get(workId) ?? noSpending(),
      blocked: [
        ...(archived ? [] : ['还没有归档。先归档，再删除']),
        ...(await readBlocked(snapshot, workId)),
      ],
    };
  });

/** 现在为什么不能删：钱可能还没有结清，或者后台正在做，删了结果就没有地方放。没有交出去的不算，不做就是了。 */
async function readBlocked(db: Kysely<Database>, workId: string): Promise<string[]> {
  const { rows } = await sql<{
    running: number;
    unknown: number;
    undelivered: number;
    simulated: number;
    exports: number;
  }>`
    select
      count(*) filter (where not simulated
        and status in ('submitting', 'submitted', 'downloading'))::int as running,
      -- 供应商太忙、回到排队的，前面几次可能扣过费。
      count(*) filter (where not simulated
        and (status = 'unknown' or (status = 'queued' and busy_refusals > 0)))::int as unknown,
      count(*) filter (where not simulated and status = 'download_failed')::int as undelivered,
      count(*) filter (where simulated
        and status in ('submitting', 'submitted', 'downloading'))::int as simulated,
      (select count(*)::int from exports
        where work_id = ${workId} and status in ('queued', 'running')) as exports
    from jobs where work_id = ${workId}`.execute(db);
  const [found] = rows;
  if (!found) return [];
  const { running, unknown, undelivered, simulated, exports } = found;
  return [
    running > 0 && `有 ${running} 个真实的生成还没有结果，等它做完，或者在“生成记录”里取消、结束`,
    unknown > 0 && `有 ${unknown} 个生成不确定有没有扣费，先在“生成记录”里处理`,
    undelivered > 0 && `有 ${undelivered} 个花过钱的结果还没有保存好，先在“生成记录”里处理`,
    simulated > 0 && `有 ${simulated} 个模拟的生成正在做，等一会儿就好`,
    exports > 0 && `有 ${exports} 份导出正在做，等它做完，或者在成片页取消`,
  ].filter((line) => line !== false);
}

/**
 * 删掉一部归档了的作品。name 是主人打的名字，要一样才删。已经删掉的什么都不做，所以没收到回答可以再来一次。
 * 返回之后记录都没有了，文件由 removeFiles 删。
 */
export async function deleteWork(
  db: Kysely<Database>,
  workId: string,
  name: string,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('works')
      .select('deleted_at')
      .where('id', '=', workId)
      .executeTakeFirst();
    if (before?.deleted_at) return;
    const [work] = await lockAlone(trx, [workId]);
    if (!work) return;
    if (work.archived_at === null) {
      throw new ApiError(409, 'not_ready', '这部作品没有归档，可能刚刚取回来了，没有删');
    }
    if (!isSameWorkName(name, work.name)) {
      throw new ApiError(400, 'invalid_input', '名称和作品的不一样，没有删');
    }
    const blocked = await readBlocked(trx, workId);
    if (blocked.length > 0) {
      const message = `现在不能删：${blocked.join('；')}`;
      throw new ApiError(409, 'not_ready', message, { place: 'records' });
    }
    // 从这里起，数据库只在这个事务里放行这一部的删除，见迁移 0032。
    await sql`select set_config('studio.deleting', ${workId}, true)`.execute(trx);
    await keepCosts(trx, workId);
    await noteFiles(trx, workId);
    // 里面有提示词和台词。配音和图没有供应商编号，要按任务的编号找。
    await sql`
      delete from simulated_requests where id in (
          select provider_job_id from jobs where work_id = ${workId} and simulated)
        or payload ->> 'jobId' in (
          select id::text from jobs where work_id = ${workId} and simulated)`.execute(trx);
    await deleteRecords(trx, workId);
    await trx
      .updateTable('works')
      .set({ deleted_at: sql<Date>`now()`, style_description: '', budget_limit_cents: null })
      .where('id', '=', workId)
      .execute();
  });
}

/** 花过的每一笔只留种类、金额和时间。留下来的试听还在任务里，不重复记。 */
const keepCosts = (trx: Kysely<Database>, workId: string) =>
  sql`
    insert into deleted_costs
        (job_id, work_id, kind, model, simulated, cents, unpriced, created_at)
      select id, work_id, kind, model, simulated, cost_cents,
          kind = 'breakdown' and not simulated and input ->> 'price' is null, created_at
        from jobs
        where work_id = ${workId} and cost_state = 'settled'
          and id not in ${keptSamples(workId)}`.execute(trx);

const noteFiles = (trx: Kysely<Database>, workId: string) =>
  sql`
    insert into files_to_remove (media_id)
      select id from media_files where work_id = ${workId} and id not in ${keptFiles(workId)}
      union
      select media_id from received_results
        where work_id = ${workId} and media_id is not null
          and job_id not in ${keptSamples(workId)}
    on conflict do nothing`.execute(trx);

/** 删掉之后还要留着的。 */
const KEPT_TABLES = ['works', 'deleted_costs'];

/**
 * 属于这部作品的全部记录。有哪些表问数据库，所以加了新表不用改这里。几张表互相引用，所以放进同一条语句里一起删：
 * 外键在整条语句做完之后才核对，那时两边都没有了，不用排先后。
 */
async function deleteRecords(trx: Kysely<Database>, workId: string): Promise<void> {
  const { rows: tables } = await sql<{ name: string; has_job: boolean }>`
    select relation.relname as name, exists (
        select from pg_attribute as job where job.attrelid = relation.oid
          and job.attname = 'job_id' and not job.attisdropped
      ) as has_job
    from pg_class as relation
      join pg_attribute as own on own.attrelid = relation.oid
        and own.attname = 'work_id' and not own.attisdropped
    where relation.relnamespace = 'public'::regnamespace and relation.relkind = 'r'
      and relation.relname <> all(${KEPT_TABLES}::text[])
    order by relation.relname`.execute(trx);
  const deletions = tables.map(({ name, has_job }) => {
    const spared =
      name === 'jobs'
        ? sql`and id not in ${keptSamples(workId)}`
        : name === 'media_files'
          ? sql`and id not in ${keptFiles(workId)}`
          : // 以前的选用可以是“取消选用”，没有任务，也要删。
            has_job
            ? sql`and (job_id is null or job_id not in ${keptSamples(workId)})`
            : sql``;
    return sql`${sql.id(`from_${name}`)} as (
      delete from ${sql.table(name)} where work_id = ${workId} ${spared})`;
  });
  await sql`with ${sql.join(deletions)} select`.execute(trx);
}

/** 一次读这么多，删完再读。 */
const FILES_AT_ONCE = 100;

/**
 * 记录已经没有了的文件，一个一个删掉。还有别的记录引用的不删。有一个删不掉就留着，下次再试，不挡住别的。启动时
 * 和每次删除之后调用，可以同时做。
 */
export async function removeFiles(
  db: Kysely<Database>,
  media: MediaStore,
  { signal, onProblem }: { signal?: AbortSignal; onProblem: (error: unknown) => void },
): Promise<void> {
  let after: string | null = null;
  while (!signal?.aborted) {
    const rows: { media_id: string }[] = await db
      .selectFrom('files_to_remove')
      .select('media_id')
      .$if(after !== null, (query) => query.where('media_id', '>', after as string))
      .orderBy('media_id')
      .limit(FILES_AT_ONCE)
      .execute();
    if (rows.length === 0) return;
    for (const { media_id: id } of rows) {
      if (signal?.aborted) return;
      after = id;
      try {
        await removeIfUnreferenced(db, media, id);
        await db.deleteFrom('files_to_remove').where('media_id', '=', id).execute();
      } catch (error) {
        onProblem(error);
      }
    }
  }
}
