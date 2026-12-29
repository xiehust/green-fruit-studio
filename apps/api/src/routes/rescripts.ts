import type { Database } from '@green-fruit/db';
import { readBudget, readLastBreakdowns, SubmissionError, submitJobs } from '@green-fruit/jobs';
import type { TextRuntime } from '@green-fruit/models/text';
import {
  type EpisodeRescripts,
  type PartialQuote,
  partialQuoteSchema,
  partialSplitSchema,
  type Rescript,
  type RescriptPreview,
  rescriptConfirmSchema,
  rescriptPreviewSchema,
  SCRIPT_EPISODE_MAX_LENGTH,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { fingerprintOf } from '../freshness.ts';
import {
  confirmRescript,
  previewRescript,
  readRescript,
  readRescripts,
  undoRescript,
} from '../rescripts.ts';
import { readKnown, toInput, toQuote } from '../scripts.ts';
import { type ChosenTextModel, chooseTextModel } from '../text-model.ts';
import { idParamsSchema } from './settings.ts';

const compareQuerySchema = z.strictObject({ scriptEpisodeId: z.uuid() });
/** 决定里可能有整集的新镜头。 */
const DECISIONS_MAX_BYTES = SCRIPT_EPISODE_MAX_LENGTH * 200;

/** 换剧本：对照、预览、确认、撤销，以及只拆新加的几段。 */
export function rescriptRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: TextRuntime },
) {
  app.get('/api/episodes/:id/rescript', async (request): Promise<Rescript> => {
    const { id } = idParamsSchema.parse(request.params);
    return readRescript(db, id, compareQuerySchema.parse(request.query).scriptEpisodeId);
  });

  /** 不会改任何东西，只是内容多，放不进地址里，所以用 POST。 */
  app.post(
    '/api/episodes/:id/rescript/preview',
    { bodyLimit: DECISIONS_MAX_BYTES },
    async (request): Promise<RescriptPreview> => {
      const { id: episodeId } = idParamsSchema.parse(request.params);
      return previewRescript(db, { episodeId, ...rescriptPreviewSchema.parse(request.body) });
    },
  );

  app.post(
    '/api/episodes/:id/rescript',
    { bodyLimit: DECISIONS_MAX_BYTES },
    async (request, reply): Promise<EpisodeRescripts> => {
      const { id: episodeId } = idParamsSchema.parse(request.params);
      const { created } = await confirmRescript(db, {
        episodeId,
        userId: currentUser(request).id,
        ...rescriptConfirmSchema.parse(request.body),
      });
      if (created) reply.code(201);
      return readRescripts(db, episodeId);
    },
  );

  app.get('/api/episodes/:id/rescripts', async (request): Promise<EpisodeRescripts> => {
    return readRescripts(db, idParamsSchema.parse(request.params).id);
  });

  app.post('/api/rescripts/:id/undo', async (request): Promise<EpisodeRescripts> => {
    const { id } = idParamsSchema.parse(request.params);
    return readRescripts(db, await undoRescript(db, { id, userId: currentUser(request).id }));
  });

  // ---- 只拆新加的几段 ----

  /** 只算价钱，不提交。段落可能很多，所以用 POST。 */
  app.post('/api/script-episodes/:id/partial-quote', async (request): Promise<PartialQuote> => {
    const { id } = idParamsSchema.parse(request.params);
    const { paragraphs } = partialQuoteSchema.parse(request.body);
    return readConsistently(db, async (snapshot) => {
      const model = await chooseTextModel(snapshot, runtime);
      return (await quotePart(snapshot, model, id, paragraphs)).quote;
    });
  });

  app.post('/api/script-episodes/:id/partial-split', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const { requestId, fingerprint, lastJobId, paragraphs } = partialSplitSchema.parse(
      request.body,
    );
    const submitted = await db
      .selectFrom('jobs')
      .select('script_episode_id')
      .where('request_id', '=', requestId)
      .executeTakeFirst();
    if (submitted) return { submitted: true };

    const model = await chooseTextModel(db, runtime);
    if (model.problem) throw new ApiError(409, 'not_ready', model.problem);
    const { quote, input, cents, workId } = await quotePart(db, model, id, paragraphs);
    if (quote.fingerprint !== fingerprint) {
      const message = '语言模型、单价或者已有的角色和地点刚刚变了，没有提交。请看过最新的再确认';
      throw new ApiError(409, 'quote_changed', message);
    }
    await submitJobs(db, {
      requestId,
      workId,
      userId: currentUser(request).id,
      agentActivityId: request.agent?.activityId ?? null,
      jobs: [
        {
          item: id,
          model,
          kind: 'breakdown',
          scriptEpisodeId: id,
          lastJobId,
          textModelId: model.id,
          input,
          estimatedCents: cents,
        },
      ],
    }).catch((error) => {
      if (error instanceof SubmissionError) throw new ApiError(409, error.code, error.message);
      if (!violatesUnique(error, 'jobs_one_pending_breakdown_per_episode')) throw error;
      throw new ApiError(409, 'not_ready', '这一集正在拆，没有提交。请等它拆完');
    });
    reply.code(201);
    return { submitted: true };
  });
}

/** 只拆这几段要发什么、多少钱。指纹里有段落、模型和价格，提交时带回来核对。 */
async function quotePart(
  db: Kysely<Database>,
  model: ChosenTextModel,
  scriptEpisodeId: string,
  paragraphs: number[],
) {
  const episode = await db
    .selectFrom('script_episodes')
    .select(['work_id', 'title', 'paragraphs'])
    .where('id', '=', scriptEpisodeId)
    .executeTakeFirst();
  if (!episode) throw new ApiError(404, 'not_found', '没有这一集剧本');
  if ((paragraphs.at(-1) ?? 0) > episode.paragraphs.length) {
    throw new ApiError(400, 'invalid_input', '新剧本里没有这一段');
  }
  const { work_id: workId } = episode;
  const known = await readKnown(db, workId);
  const { input, cents, maxCents } = toInput(episode, known, model, paragraphs);
  const last = await readLastBreakdowns(db, [scriptEpisodeId], { isPartial: true });
  const base = toQuote(model);
  const quote: PartialQuote = {
    model: base,
    estimatedCents: model.price ? cents : null,
    maxCents: model.price ? maxCents : null,
    fingerprint: fingerprintOf([base.fingerprint, input.request, paragraphs, cents]),
    lastJobId: last.get(scriptEpisodeId) ?? null,
    budget: await readBudget(db, workId),
  };
  return { quote, input, cents, workId };
}
