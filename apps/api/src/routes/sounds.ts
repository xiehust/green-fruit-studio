import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type BatchProgress,
  type SoundQuote,
  soundQuoteSchema,
  soundSubmissionSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { findBatch } from '../batches.ts';
import { readConsistently } from '../consistent-read.ts';
import { planSounds } from '../sounds.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';

/** 给一集、一场或者几段补现场声，给用到的地点做环境声，见 ADR 0030。取消和进展用一批任务的接口。 */
export function soundRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  // 要传的内容多，所以用 POST，但只读不写。
  app.post('/api/sounds/quote', async (request): Promise<SoundQuote> => {
    const options = soundQuoteSchema.parse(request.body);
    return (await readConsistently(db, (snapshot) => planSounds(snapshot, runtime, options))).quote;
  });

  app.post('/api/sounds', async (request, reply): Promise<BatchProgress> => {
    const { requestId, fingerprint, ...options } = soundSubmissionSchema.parse(request.body);
    const isNew = await submitOnce(db, requestId, async () => {
      const { quote, jobs } = await readConsistently(db, (snapshot) =>
        planSounds(snapshot, runtime, options),
      );
      if (quote.fingerprint !== fingerprint) throw quoteChanged();
      await submit(db, {
        requestId,
        workId: quote.workId,
        userId: currentUser(request).id,
        agent: request.agent,
        recheck: async (trx) =>
          (await planSounds(trx, runtime, options)).quote.fingerprint === fingerprint,
        jobs,
      });
    });
    if (isNew) reply.code(201);
    return findBatch(db, requestId);
  });
}
