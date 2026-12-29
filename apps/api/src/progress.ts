import type { Database } from '@green-fruit/db';
import { isStuck, readSpendingOfShots } from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  activityOf,
  type Candidate,
  type EpisodeProgress,
  type JobStatus,
  type Selection,
  type ShotProgress,
  type ShotStage,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readCandidates } from './candidates.ts';
import { quoteVideo, type VideoQuote } from './quotes.ts';
import { readSegment } from './segments.ts';

/** 一集里每个镜头做到了哪一步，以及一共花了多少。 */
export async function readEpisodeProgress(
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
  const stages = new Map(
    await Promise.all(
      segments.map(async (id) => {
        const content = await readSegment(db, id);
        const found = await readCandidates(db, id, content);
        const shown =
          found.candidates.find((one) => one.jobId === found.selection?.jobId) ??
          found.candidates[0];
        const stage = {
          ...stageOf(await quoteVideo(db, runtime, content), found),
          videoId: shown?.result.mediaId ?? null,
        };
        return [id, stage] as const;
      }),
    ),
  );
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
      return {
        shotId: shot.id,
        ...(stages.get(shot.segment_id) as Pick<ShotProgress, 'stage' | 'reasons' | 'videoId'>),
        active: activityOf(jobs),
        attentionJobId: jobs.find(needsPerson)?.id ?? null,
      };
    }),
  };
}

/** 选用了的看它有没有过期；还没有选用的，看差哪一步。 */
function stageOf(
  { preview, unfilled, unspoken }: VideoQuote,
  { candidates, selection }: { candidates: Candidate[]; selection: Selection | null },
): Pick<ShotProgress, 'stage' | 'reasons'> {
  const changesOf = (candidate: Candidate | undefined) => [
    ...new Set(candidate?.changes.map((change) => change.what)),
  ];
  const at = (stage: ShotStage, reasons: string[] = []) => ({ stage, reasons });
  const selected = candidates.find((one) => one.jobId === selection?.jobId);
  if (selected) return selected.expired ? at('expired', changesOf(selected)) : at('selected');
  if (candidates.some((one) => !one.expired)) return at('to_select');
  if (candidates.length > 0) return at('expired', changesOf(candidates[0]));
  if (unfilled.length > 0) return at('incomplete', unfilled);
  if (unspoken.length > 0) return at('no_speech', unspoken);
  return preview.quote ? at('not_generated') : at('incomplete', preview.problems);
}

async function readUnfinished(db: Kysely<Database>, shots: { id: string; segment_id: string }[]) {
  if (shots.length === 0) return [];
  return db
    .selectFrom('jobs')
    .select([
      'id',
      'shot_id',
      'segment_id',
      'status',
      'attempts',
      'overdue_at',
      'provider_status',
      'video_mode as mode',
    ])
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
