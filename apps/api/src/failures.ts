import { isDeepStrictEqual } from 'node:util';
import type { Database } from '@green-fruit/db';
import { snapshotHash } from '@green-fruit/models';
import type { LineDelivery, ShotFailure, SpokenDelivery, VoiceDelivery } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import type { SegmentContent } from './segments.ts';
import { toSpokenLine } from './takes.ts';

/** 没有结果，之后也没有再试过。 */
export interface Failure extends ShotFailure {
  shotId: string;
  segmentId: string;
  /** 提交时那份内容的哈希。配音和以前的任务没有。 */
  hash: string | null;
  /** 最近一次是由人结束的，那时已经知道了。 */
  endedByPerson: boolean;
  /** 有人在首页收起了提醒，之后没有再失败过。 */
  isDismissed: boolean;
}

/**
 * 每段视频、每句配音最近一次没有生成成功的任务，新的在前。不写 shotIds 时看全部镜头。
 *
 * 不列的：已经有结果的，之后又提交过的，由人结束的（那时已经知道了；接着查之后又
 * 自己停下的要列），以及台词、音色或怎么念后来改了的。
 * 由人决定不再等、但供应商可能还在做的视频也列出来，免得以为没有交过，又花一次钱；规则和
 * readPendingVideos 一样。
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
    is_stopped: boolean;
    ended_by_person: boolean;
    line_text: string | null;
    line_delivery: Partial<LineDelivery> | null;
    voice_id: string | null;
    usual_delivery: Partial<VoiceDelivery> | null;
    used_delivery: SpokenDelivery | null;
  }>`
    select job.id, job.kind, job.problem, shots.id as shot_id, shots.segment_id, job.snapshot_hash,
      exists (
        select from dismissed_reminders as reminder
        where reminder.job_id = job.id and reminder.created_at >= last.created_at
      ) as is_dismissed,
      job.stopped_at is not null as is_stopped, last.user_id is not null as ended_by_person,
      line.text as line_text, line.delivery as line_delivery, speaker.voice_id,
      speaker.delivery as usual_delivery, job.input->'delivery' as used_delivery
    from jobs as job
    join shots on shots.id = job.shot_id
    left join lines as line on line.id = job.line_id
    left join characters as speaker on speaker.id = line.character_id
    join lateral (
      select event.user_id, event.created_at from job_events as event
      where event.job_id = job.id and event.status = 'failed'
      order by event.created_at desc, event.id desc
      limit 1
    ) as last on true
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
      and (
        last.user_id is null
        or (job.kind = 'video' and job.stopped_at is not null and job.overdue_at >= now())
      )
      and (job.kind = 'video'
        or (line.text = job.input->>'text' and speaker.voice_id = job.input->>'voiceId'))
    order by job.created_at desc, job.id desc`.execute(db);
  const isUnchanged = (row: (typeof rows)[number]) => {
    if (row.kind === 'video' || row.line_text === null) return true;
    const line = { text: row.line_text, delivery: row.line_delivery ?? {} };
    const speaker = { voice_id: row.voice_id, delivery: row.usual_delivery ?? {} };
    return isDeepStrictEqual(toSpokenLine(line, speaker).delivery, row.used_delivery ?? {});
  };
  return rows.filter(isUnchanged).map((row) => ({
    jobId: row.id,
    kind: row.kind,
    problem: row.problem,
    shotId: row.shot_id,
    segmentId: row.segment_id,
    hash: row.snapshot_hash,
    isDismissed: row.is_dismissed,
    stopped: row.is_stopped,
    endedByPerson: row.ended_by_person,
  }));
}

/** 界面用到的部分。 */
export const toShotFailure = (failure: Failure | undefined): ShotFailure | null =>
  failure
    ? {
        jobId: failure.jobId,
        kind: failure.kind,
        problem: failure.problem,
        stopped: failure.stopped,
      }
    : null;

/**
 * 内容还和那次提交时一样，原样再提交多半还会失败。改过的就不再提；不再等的，改没改都可能有结果。
 */
export const stillFails = (
  { kind, hash, segmentId, stopped }: Failure,
  contents: ReadonlyMap<string, SegmentContent>,
): boolean => {
  const content = contents.get(segmentId);
  if (kind === 'speech' || stopped || hash === null || !content) return true;
  return (
    snapshotHash(content.snapshot) === hash ||
    // 照标准音拍的，提交的是另一份。
    (content.spoken !== null && snapshotHash(content.spoken) === hash)
  );
};
