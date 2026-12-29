import type { Database } from '@green-fruit/db';
import { isStuck, readSpendingOfShots } from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  type EpisodeProgress,
  type JobStatus,
  type ShotProgress,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { listFailures, stillFails } from './failures.ts';
import { readSegments } from './segments.ts';
import { readStages, type SegmentStage } from './stages.ts';

export const readEpisodeProgress = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
) => readConsistently(db, (snapshot) => readEpisodeProgressIn(snapshot, runtime, episodeId));

/** 一集里每个镜头做到了哪一步，以及一共花了多少。要在 readConsistently 里调用。 */
export async function readEpisodeProgressIn(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
): Promise<EpisodeProgress> {
  const shots = await db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .select(['shots.id', 'shots.segment_id'])
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .execute();
  const spending = await readSpendingOfShots(
    db,
    shots.map((shot) => ({ id: shot.id, segmentId: shot.segment_id })),
  );
  const unfinished = await readUnfinished(db, shots);
  const work = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select('works.budget_limit_cents')
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();

  // 同一段里的镜头一起生成，进展也相同，每段只算一次。
  const segments = [...new Set(shots.map((shot) => shot.segment_id))];
  const contents = await readSegments(db, segments);
  const stages = await readStages(db, runtime, contents);
  const failures = (
    await listFailures(
      db,
      shots.map((shot) => shot.id),
    )
  ).filter((failure) => stillFails(failure, contents));
  return {
    spending,
    budgetLimitCents: work?.budget_limit_cents ?? null,
    shots: shots.map((shot): ShotProgress => {
      const jobs = unfinished.filter(
        (job) => job.shot_id === shot.id || job.segment_id === shot.segment_id,
      );
      const needsPerson = (job: (typeof jobs)[number]) =>
        !isActive(job) || isStuck(job) || job.provider_status === 'paused';
      const isActive = ({ status }: { status: JobStatus }) => ACTIVE_STATUSES.includes(status);
      const failure = failures.find((one) =>
        one.kind === 'video' ? one.segmentId === shot.segment_id : one.shotId === shot.id,
      );
      return {
        shotId: shot.id,
        ...(stages.get(shot.segment_id) as SegmentStage),
        active: jobs.some(isActive),
        attentionJobId: jobs.find(needsPerson)?.id ?? null,
        failure: failure
          ? { jobId: failure.jobId, kind: failure.kind, problem: failure.problem }
          : null,
      };
    }),
  };
}

async function readUnfinished(db: Kysely<Database>, shots: { id: string; segment_id: string }[]) {
  if (shots.length === 0) return [];
  return db
    .selectFrom('jobs')
    .select(['id', 'shot_id', 'segment_id', 'status', 'attempts', 'overdue_at', 'provider_status'])
    .where('status', 'in', [...ACTIVE_STATUSES, ...ATTENTION_STATUSES])
    .where((eb) =>
      eb.or([
        eb(
          'shot_id',
          'in',
          shots.map((shot) => shot.id),
        ),
        eb(
          'segment_id',
          'in',
          shots.map((shot) => shot.segment_id),
        ),
      ]),
    )
    .orderBy('created_at')
    .execute();
}
