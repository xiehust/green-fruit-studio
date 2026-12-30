import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { type Voice, voiceSampleSubmissionSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';
import { quoteSample, readVoices } from '../voices.ts';
import { idParamsSchema } from './settings.ts';

/** 能选的音色，和做试听。试听第一版只给主人点，所以不在 agent 的名单里。 */
export function voiceRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/voices', async (): Promise<Voice[]> => readVoices(db, runtime));

  /** 做一个音色的试听，花的是这部作品的预算。返回最新的音色列表。 */
  app.post('/api/works/:id/voice-samples', async (request, reply): Promise<Voice[]> => {
    const { id: workId } = idParamsSchema.parse(request.params);
    const { requestId, voiceId, fingerprint } = voiceSampleSubmissionSchema.parse(request.body);
    const isNew = await submitOnce(db, requestId, async () => {
      const work = await db
        .selectFrom('works')
        .select('id')
        .where('id', '=', workId)
        .executeTakeFirst();
      if (!work) throw new ApiError(404, 'not_found', '没有这部作品');
      const quote = await quoteSample(db, runtime, voiceId);
      if (!quote.job) throw new ApiError(409, 'not_ready', quote.problem);
      if (quote.fingerprint !== fingerprint) throw quoteChanged();
      await submit(db, {
        requestId,
        workId,
        userId: currentUser(request).id,
        agent: request.agent,
        recheck: async (trx) =>
          (await quoteSample(trx, runtime, voiceId)).fingerprint === fingerprint,
        jobs: [quote.job],
      }).catch((error) => {
        // 在另一部作品里刚好也点了同一个。
        if (!violatesUnique(error, 'jobs_one_pending_voice_sample')) throw error;
        throw new ApiError(409, 'not_ready', '这个音色的试听正在做，没有再提交');
      });
    });
    if (isNew) reply.code(201);
    return readVoices(db, runtime);
  });
}
