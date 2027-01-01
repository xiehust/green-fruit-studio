import type { Database } from '@green-fruit/db';
import { readSpendingOfShots } from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  activityOf,
  type EpisodeProgress,
  isHeld,
  type SceneProgress,
  type ShotProgress,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { isNotShelved } from './archive.ts';
import { needsPerson } from './attention.ts';
import { readConsistently } from './consistent-read.ts';
import { listFailures, stillFails, toShotFailure } from './failures.ts';
import { readSegments, type SegmentContent } from './segments.ts';
import { readStages, type SegmentStage } from './stages.ts';

export const readEpisodeProgress = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
  options: { withoutOpenings?: boolean } = {},
) =>
  readConsistently(db, (snapshot) =>
    readEpisodeProgressIn(snapshot, runtime, episodeId, undefined, options),
  );

/**
 * 一集里每个镜头做到了哪一步，以及一共花了多少。要在 readConsistently 里调用。
 * 各段的内容已经读过时传进来，不再读一遍。
 */
export async function readEpisodeProgressIn(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
  read?: ReadonlyMap<string, SegmentContent>,
  options: { withoutOpenings?: boolean } = {},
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
  // 补现场声时视频已经有了，不能说成正在生成。
  const unfinished = (await readUnfinished(db, shots)).filter(({ kind }) => kind !== 'sound');
  const segmentOf = new Map(shots.map((shot) => [shot.id, shot.segment_id]));
  const work = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select('works.budget_limit_cents')
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();

  // 同一段里的镜头一起生成，进展也相同，每段只算一次。
  const segments = [...new Set(shots.map((shot) => shot.segment_id))];
  const contents = read ?? (await readSegments(db, segments, options));
  const stages = await readStages(db, runtime, contents);
  const starts = await readVideoStarts(
    db,
    [...stages.values()].flatMap(({ videoId }) => videoId ?? []),
  );
  const failures = (
    await listFailures(
      db,
      shots.map((shot) => shot.id),
    )
  ).filter((failure) => stillFails(failure, contents));
  return {
    scenes: await readSceneProgress(db, episodeId),
    spending,
    budgetLimitCents: work?.budget_limit_cents ?? null,
    shots: shots.map((shot): ShotProgress => {
      const jobs = unfinished.filter(
        (job) => job.shot_id === shot.id || job.segment_id === shot.segment_id,
      );
      // 台词在同一段的另一个镜头里：进展是整段的，正在配音时不能说这个镜头还没有配音。
      const together = unfinished.filter(
        (job) => job.shot_id !== null && segmentOf.get(job.shot_id) === shot.segment_id,
      );
      const waiting = jobs.find(needsPerson);
      const failure = failures.find((one) =>
        one.kind === 'video' ? one.segmentId === shot.segment_id : one.shotId === shot.id,
      );
      return {
        shotId: shot.id,
        ...(stages.get(shot.segment_id) as SegmentStage),
        videoAtMs: starts.get(shot.id) ?? 0,
        speech: countSpeech(contents.get(shot.segment_id), shot.id),
        active: activityOf(
          [...new Set([...jobs, ...together])].map((job) => ({
            ...job,
            providerStatus: job.provider_status,
          })),
        ),
        attentionJobId: waiting?.id ?? null,
        attentionHeld:
          waiting !== undefined && isHeld({ ...waiting, providerStatus: waiting.provider_status }),
        failure: toShotFailure(failure),
      };
    }),
  };
}

/** 每一场的舞台做到哪里了。不管几场，只查一次。没有摆过、只写了“想怎么站”的，人是空的，不算摆过。 */
const readSceneProgress = (db: Kysely<Database>, episodeId: string): Promise<SceneProgress[]> =>
  db
    .selectFrom('scenes')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .leftJoin('stages', (join) =>
      join
        .onRef('stages.scene_id', '=', 'scenes.id')
        // 改回没有摆过的，保存编号等于场的编号。
        .onRef('stages.save_id', '<>', 'scenes.id'),
    )
    .select(['scenes.id as sceneId', 'locations.name as place', 'scenes.time'])
    .select([
      sql<number>`(row_number() over (order by scenes.position))::int`.as('number'),
      sql<string[]>`array(
        select shots.id::text from shots where shots.scene_id = scenes.id order by shots.position
      )`.as('shotIds'),
      sql<boolean>`exists (
        select from shot_cast join shots on shots.id = shot_cast.shot_id
          where shots.scene_id = scenes.id
      )`.as('hasPeople'),
      sql<boolean>`coalesce(jsonb_array_length(stages.content -> 'people') > 0, false)`.as(
        'arranged',
      ),
      sql<number>`(
        select count(*)::int from shots where shots.scene_id = scenes.id and (
          select job_id from picture_choices where picture_choices.shot_id = shots.id
            order by created_at desc, id desc limit 1
        ) is not null
      )`.as('openings'),
    ])
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .execute();

/**
 * 几个镜头合成一段的视频里，每个镜头从哪里开始。按生成时的时长算，和预演一样（cutOf）。
 * 只有一个镜头的不返回。
 */
async function readVideoStarts(
  db: Kysely<Database>,
  mediaIds: string[],
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom('job_files as file')
    .innerJoin('jobs', 'jobs.id', 'file.job_id')
    .select(sql<{ id: string; durationMs: number }[]>`jobs.input->'snapshot'->'shots'`.as('shots'))
    .where('file.role', '=', 'result')
    .where('file.media_id', '=', anyOf(mediaIds))
    .where(sql<boolean>`jsonb_array_length(jobs.input->'snapshot'->'shots') > 1`)
    .execute();
  return new Map(
    rows.flatMap(({ shots }) => {
      let next = 0;
      return shots.map(({ id, durationMs }) => {
        const start = next;
        next += durationMs;
        return [id, start] as const;
      });
    }),
  );
}

/** 一段里可以有几个镜头，只数这个镜头自己的台词。过期又没有确认的配音不能用。 */
function countSpeech(content: SegmentContent | undefined, shotId: string): ShotProgress['speech'] {
  const lines = content?.snapshot.shots.find(({ id }) => id === shotId)?.lines ?? [];
  // 照标准音说的不用配音，不能写成还没有配好。
  const isSpoken = content?.speaking.isUsed || content?.opening?.isUsed;
  const ready = isSpoken ? lines : lines.filter(({ speech }) => speech !== null);
  return {
    ...{ lines: lines.length, ready: ready.length },
    ...(lines.length > 0 && isSpoken ? { isSpoken: true as const } : {}),
  };
}

/** 一集里还没有结束、或者等人处理的任务的编号。 */
export async function readUnfinishedIds(
  db: Kysely<Database>,
  episodeId: string,
): Promise<string[]> {
  const shots = await db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .select(['shots.id', 'shots.segment_id'])
    .where('scenes.episode_id', '=', episodeId)
    .execute();
  return (await readUnfinished(db, shots)).map(({ id }) => id);
}

async function readUnfinished(db: Kysely<Database>, shots: { id: string; segment_id: string }[]) {
  if (shots.length === 0) return [];
  return db
    .selectFrom('jobs')
    .select([
      'id',
      'kind',
      'shot_id',
      'segment_id',
      'status',
      'attempts',
      'overdue_at',
      'provider_status',
      'confirm_reasons',
      'video_mode as mode',
      'stall',
    ])
    .where('status', 'in', [...ACTIVE_STATUSES, ...ATTENTION_STATUSES])
    .where(isNotShelved)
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
