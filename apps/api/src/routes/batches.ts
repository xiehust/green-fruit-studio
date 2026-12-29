import type { Database } from '@green-fruit/db';
import { transitions } from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type BatchCancellation,
  type BatchProgress,
  type BatchQuote,
  batchQuoteSchema,
  batchSubmissionSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { findBatch, planBatch } from '../batches.ts';
import { readConsistently } from '../consistent-read.ts';
import { quoteChanged, submit, submitOnce } from '../submission.ts';
import { ownerOnly } from './jobs.ts';
import { idParamsSchema } from './settings.ts';

/** 一次给很多镜头报价、提交和取消。一次提交就是同一个请求编号的全部任务，不另外存一份。 */
export function batchRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  // 要传的内容多，所以用 POST，但只读不写。
  app.post('/api/batches/quote', async (request): Promise<BatchQuote> => {
    const options = batchQuoteSchema.parse(request.body);
    return (await readConsistently(db, (snapshot) => planBatch(snapshot, runtime, options))).quote;
  });

  app.post('/api/batches', async (request, reply): Promise<BatchProgress> => {
    const { requestId, fingerprint, ...options } = batchSubmissionSchema.parse(request.body);
    const isNew = await submitOnce(db, requestId, async () => {
      const { quote, jobs, pending } = await readConsistently(db, (snapshot) =>
        planBatch(snapshot, runtime, options),
      );
      if (quote.fingerprint !== fingerprint) throw quoteChanged();
      await submit(db, {
        requestId,
        workId: quote.workId,
        userId: currentUser(request).id,
        agentActivityId: request.agent?.activityId ?? null,
        pending,
        pendingScope: 'all',
        recheck: async (trx) =>
          (await planBatch(trx, runtime, options)).quote.fingerprint === fingerprint,
        jobs,
      });
    });
    if (isNew) reply.code(201);
    return findBatch(db, requestId);
  });

  app.get('/api/batches/:id', async (request): Promise<BatchProgress> => {
    return findBatch(db, idParamsSchema.parse(request.params).id);
  });

  /** 只取消还没有提交给供应商的。重复取消没有关系。 */
  app.post('/api/batches/:id/cancel', async (request): Promise<BatchCancellation> => {
    const { id } = idParamsSchema.parse(request.params);
    const batch = await findBatch(db, id);
    if (request.agent && !batch.simulated) throw ownerOnly();
    const { cancelled, submitting } = await transitions.cancelQueuedOf(
      db,
      id,
      currentUser(request).id,
    );
    const progress = await findBatch(db, id);
    // 正在提交的也算在 progress.submitted 里，单独说，因为它们可能还取消得掉。
    const submitted = Math.max(0, progress.submitted - submitting);
    return { cancelled, submitting, submitted, progress };
  });
}
