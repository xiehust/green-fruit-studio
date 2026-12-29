import type { Database } from '@green-fruit/db';
import { confirmHeldJobs, transitions } from '@green-fruit/jobs';
import {
  type HeldCancellation,
  type HeldJobs,
  heldCancellationSchema,
  heldConfirmationSchema,
  type JobStatus,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';
import { readHeldJobs } from '../held-jobs.ts';
import { explainRefusal } from '../submission.ts';
import { findWork, idParamsSchema } from './settings.ts';

/** 供应商已经收下的，不管做完没有。 */
const SUBMITTED: readonly JobStatus[] = [
  'submitted',
  'downloading',
  'download_failed',
  'succeeded',
];

/** 余额不足停下的任务：一次确认接着交，或者一次取消。 */
export function heldJobRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  const read = (workId: string) =>
    readConsistently(db, async (snapshot) => {
      await findWork(snapshot, workId);
      return readHeldJobs(snapshot, workId);
    });

  app.get('/api/works/:id/held-jobs', async (request): Promise<HeldJobs> => {
    return (await read(idParamsSchema.parse(request.params).id)).held;
  });

  // 重复提交不会多花：任务还是那几个，第二次已经没有要确认的，会说明刚刚变了。
  app.post('/api/works/:id/held-jobs/confirm', async (request): Promise<HeldJobs> => {
    const { id } = idParamsSchema.parse(request.params);
    const { fingerprint } = heldConfirmationSchema.parse(request.body);
    const { held, toConfirm } = await read(id);
    if (held.fingerprint !== fingerprint) {
      const message = '停下的任务、内容或者价格刚刚变了，没有接着交。请看过最新的再确认';
      throw new ApiError(409, 'quote_changed', message);
    }
    const userId = currentUser(request).id;
    await confirmHeldJobs(db, { workId: id, userId, jobs: toConfirm }).catch(explainRefusal);
    return (await read(id)).held;
  });

  app.post('/api/works/:id/held-jobs/cancel', async (request): Promise<HeldCancellation> => {
    const { id } = idParamsSchema.parse(request.params);
    const { jobIds } = heldCancellationSchema.parse(request.body);
    const userId = currentUser(request).id;
    const { rest, ...done } = await transitions.cancelHeld(db, id, jobIds, userId);
    const unknown = rest.filter(({ status }) => status === 'unknown').length;
    const ended = rest.filter(({ status }) => ['failed', 'cancelled'].includes(status)).length;
    const submitted = rest.filter(({ status }) => SUBMITTED.includes(status));
    return {
      ...done,
      submitted: submitted.length,
      submittedCents: submitted.reduce((sum, { cents }) => sum + cents, 0),
      unknown,
      ended,
      held: (await read(id)).held,
    };
  });
}
