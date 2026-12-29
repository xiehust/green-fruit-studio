import type { Database } from '@green-fruit/db';
import { snapshotHash } from '@green-fruit/models';
import type { ShotFailure } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import type { SegmentContent } from './segments.ts';

/** 没有生成成功，之后也没有再试过。 */
export interface Failure extends ShotFailure {
  shotId: string;
  segmentId: string;
  /** 提交时那份内容的哈希。配音和以前的任务没有。 */
  hash: string | null;
  /** 有人在首页收起了提醒。 */
  isDismissed: boolean;
}

/**
 * 每段视频、每句配音最近一次没有生成成功的任务，新的在前。不写 shotIds 时看全部镜头。
 *
 * 不列的：已经有结果的，之后又提交过的，由人结束的（那时已经知道了），以及台词或音色后来改了的。
 * 视频的内容有没有改，要用 stillFails 再看一次。
 */
export async function listFailures(
  db: Kysely<Database>,
  shotIds?: readonly string[],
): Promise<Failure[]> {
  const { rows } = await sql<{
    id: string;
    kind: 'video' | 'speech';
    problem: string;
    shot_id: string;
    segment_id: string;
    snapshot_hash: string | null;
    is_dismissed: boolean;
  }>`
    select job.id, job.kind, job.problem, shots.id as shot_id, shots.segment_id, job.snapshot_hash,
      exists (select from dismissed_reminders where job_id = job.id) as is_dismissed
    from jobs as job
    join shots on shots.id = job.shot_id
    where job.status = 'failed' and job.kind in ('video', 'speech')
      ${
        shotIds
          ? sql`and shots.segment_id in
        (select segment_id from shots where id = any(${shotIds}::uuid[]))`
          : sql``
      }
      and not exists (
        select from jobs as other
        where other.kind = job.kind and other.id <> job.id
          and case job.kind when 'video' then other.segment_id = job.segment_id
            else other.line_id = job.line_id end
          and (other.status = 'succeeded'
            or (other.created_at, other.id) > (job.created_at, job.id))
      )
      and not exists (
        select from job_events as event
        where event.job_id = job.id and event.status = 'failed' and event.user_id is not null
      )
      and (job.kind = 'video' or exists (
        select from lines join characters on characters.id = lines.character_id
        where lines.id = job.line_id and lines.text = job.input->>'text'
          and characters.voice_id = job.input->>'voiceId'
      ))
    order by job.created_at desc, job.id desc`.execute(db);
  return rows.map((row) => ({
    jobId: row.id,
    kind: row.kind,
    problem: row.problem,
    shotId: row.shot_id,
    segmentId: row.segment_id,
    hash: row.snapshot_hash,
    isDismissed: row.is_dismissed,
  }));
}

/** 内容还和那次提交时一样，原样再提交多半还会失败。改过的就不再提。 */
export const stillFails = (
  { kind, hash, segmentId }: Failure,
  contents: ReadonlyMap<string, SegmentContent>,
): boolean => {
  const content = contents.get(segmentId);
  if (kind === 'speech' || hash === null || !content) return true;
  return snapshotHash(content.snapshot) === hash;
};
