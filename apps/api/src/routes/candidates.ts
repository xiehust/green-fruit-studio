import type { Database } from '@green-fruit/db';
import type { DetectedChange } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  acceptanceInputSchema,
  type EpisodeProgress,
  type Freshness,
  selectionInputSchema,
  selectOnlySchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { readCandidates } from '../candidates.ts';
import { findShot } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { readEpisodeProgress } from '../progress.ts';
import { findSegment, readSegment } from '../segments.ts';
import { selectOnly } from '../select-only.ts';
import { idParamsSchema } from './settings.ts';

/** 候选的选用，以及“没影响，继续用”。都不删除候选，也不会重新生成。 */
export function candidateRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  for (const { url, table, column, kind, label } of [
    {
      url: '/api/segments/:id/selection',
      table: 'segments',
      column: 'segment_id',
      kind: 'video',
      label: '镜头',
    },
    {
      url: '/api/lines/:id/selection',
      table: 'lines',
      column: 'line_id',
      kind: 'speech',
      label: '台词',
    },
  ] as const) {
    app.post(url, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const { jobId, replaces } = selectionInputSchema.parse(request.body);
      const userId = currentUser(request).id;
      await db.transaction().execute(async (trx) => {
        // 先锁住，同时选两个时一个一个来。
        const owner = await trx
          .selectFrom(table)
          .select('work_id')
          .where('id', '=', id)
          .forNoKeyUpdate()
          .executeTakeFirst();
        if (!owner) throw new ApiError(404, 'not_found', `这个${label}已经不在了，请刷新`);
        // 合成一段或拆开之前的候选，拍的镜头和现在的段不一样。
        if (kind === 'video') await findSegment(trx, id);
        const current = await trx
          .selectFrom('selections')
          .select('job_id')
          .where(column, '=', id)
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc')
          .limit(1)
          .executeTakeFirst();
        const selected = current?.job_id ?? null;
        // 重复的请求，或者别处已经选了同一个，不用再记一次。
        if (selected === jobId) return;
        if (selected !== replaces) {
          const message = '选用的候选刚被改过，没有更换。请看过现在选用的再决定';
          throw new ApiError(409, 'version_conflict', message);
        }
        if (jobId) {
          const candidate = await trx
            .selectFrom('jobs')
            .select('id')
            .where('id', '=', jobId)
            .where(column, '=', id)
            .where('kind', '=', kind)
            .where('status', '=', 'succeeded')
            .executeTakeFirst();
          if (!candidate) {
            throw new ApiError(400, 'invalid_input', `它不是这个${label}的候选，不能选用`);
          }
        }
        await trx
          .insertInto('selections')
          .values({ work_id: owner.work_id, [column]: id, job_id: jobId, selected_by: userId })
          .execute();
      });
      return reply.code(204).send();
    });
  }

  // 只有一个候选的几段，一起选用。
  app.post('/api/episodes/:id/selections', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const { choices } = selectOnlySchema.parse(request.body);
    await selectOnly(db, { episodeId: id, choices, userId: currentUser(request).id });
    return reply.code(204).send();
  });

  app.post('/api/jobs/:id/accept-changes', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const { fingerprint } = acceptanceInputSchema.parse(request.body);
    const job = await db
      .selectFrom('jobs')
      .select(['work_id', 'segment_id', 'shot_id', 'line_id', 'kind', 'status'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (job?.status !== 'succeeded') throw new ApiError(404, 'not_found', '没有这个候选');
    const latest = await readFreshness(db, id, job);
    if (!latest) throw new ApiError(404, 'not_found', '这个候选的镜头或台词已经不在了');
    if (latest.changesFingerprint !== fingerprint) {
      throw new ApiError(409, 'version_conflict', '内容刚又改过，没有确认。请看过最新的改动再决定');
    }
    // 没有改动时不用确认。
    if (latest.detected.length > 0) {
      await db
        .insertInto('accepted_changes')
        .values({
          work_id: job.work_id,
          job_id: id,
          fingerprint,
          changes: JSON.stringify(latest.detected),
          accepted_by: currentUser(request).id,
        })
        .onConflict((conflict) => conflict.constraint('accepted_changes_unique').doNothing())
        .execute();
    }
    return reply.code(204).send();
  });

  app.get('/api/episodes/:id/progress', async (request): Promise<EpisodeProgress> => {
    const { id } = idParamsSchema.parse(request.params);
    // agent 平常不用开场图，还差什么照老办法说。
    return readEpisodeProgress(db, runtime, id, { withoutOpenings: request.agent !== null });
  });
}

async function readFreshness(
  db: Kysely<Database>,
  jobId: string,
  job: { segment_id: string | null; shot_id: string | null; line_id: string | null },
): Promise<(Freshness & { detected: DetectedChange[] }) | undefined> {
  if (job.segment_id) {
    const content = await readSegment(db, job.segment_id);
    if (content.shots.length === 0) return undefined;
    const { candidates, detected } = await readCandidates(db, job.segment_id, content);
    return withDetected(candidates, detected);
  }
  if (!job.shot_id || !job.line_id) return undefined;
  const { segment } = await findShot(db, job.shot_id);
  const line = (await readSegment(db, segment.id)).takes.get(job.line_id);
  return line && withDetected(line.takes, line.detected);

  function withDetected(
    list: (Freshness & { jobId: string })[],
    detected: Map<string, DetectedChange[]>,
  ) {
    const found = list.find((one) => one.jobId === jobId);
    return found && { ...found, detected: detected.get(jobId) ?? [] };
  }
}
