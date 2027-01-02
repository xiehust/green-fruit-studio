import type { Database } from '@green-fruit/db';
import {
  isWorkerRunning,
  type ReceivedInfo,
  readBudget,
  readJobs,
  readPaid,
  readSpendingByShot,
  transitions,
} from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import { type VideoInput, withSeed } from '@green-fruit/models';
import { accountOf, type ModelRuntime } from '@green-fruit/models/sand-ai';
import { listSimulatedVideos } from '@green-fruit/models/simulated';
import {
  isMusicJob,
  type Job,
  receivedDecisionSchema,
  resolutionSchema,
  resumeSchema,
  type SegmentPreview,
  type ShotJobs,
  SPEECH_SCENARIOS,
  type SpendingByMode,
  speechSubmissionSchema,
  stopWaitingSchema,
  type VendorClue,
  videoSubmissionSchema,
  type WorkJobs,
} from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { readCandidates } from '../candidates.ts';
import { readConsistently } from '../consistent-read.ts';
import { violatesUnique } from '../database-errors.ts';
import { findShot } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { readHeldJobs } from '../held-jobs.ts';
import { quoteSpeech, quoteVideo } from '../quotes.ts';
import { readRetiredCandidates } from '../retired-candidates.ts';
import { readSegment, readSegmentIn } from '../segments.ts';
import { quoteChanged, speechPending, submit, submitOnce } from '../submission.ts';
import { sendMedia } from './media.ts';
import { findWork, idParamsSchema } from './settings.ts';

/** 收费的任务，agent 没有主人的批准，连取消也不行。模拟的、交给主人自己机器的可以。 */
export async function requireApproved(
  db: Kysely<Database>,
  agent: FastifyRequest['agent'],
  which: Parameters<typeof readPaid>[1],
): Promise<void> {
  if (!agent || agent.approvalId || (await readPaid(db, which)).length === 0) return;
  throw new ApiError(403, 'forbidden', '收费的任务要主人批准才能动');
}

/** 配音和视频的提交、查看和人工处理。实际执行在后台任务进程里。 */
export function jobRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  app.get('/api/shots/:id/jobs', async (request): Promise<ShotJobs> => {
    return readShotJobs(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.get('/api/works/:id/jobs', async (request): Promise<WorkJobs> => {
    const { id } = idParamsSchema.parse(request.params);
    return readConsistently(db, async (snapshot) => ({
      work: await findWork(snapshot, id),
      budget: await readBudget(snapshot, id),
      jobs: await readJobs(snapshot, { workId: id }),
      held: await readHeld(snapshot, id),
      workerRunning: await isWorkerRunning(snapshot),
    }));
  });

  app.post('/api/shots/:id/speech', async (request, reply): Promise<ShotJobs> => {
    const { id } = idParamsSchema.parse(request.params);
    const { requestId, lines, scenario } = speechSubmissionSchema.parse(request.body);
    if (!SPEECH_SCENARIOS.includes(scenario)) {
      throw new ApiError(400, 'invalid_input', '配音不能模拟这种情况');
    }
    const isNew = await submitOnce(db, requestId, async () => {
      const shot = await findShot(db, id);
      const quotes = await quoteSpeech(db, runtime, shot);
      const jobs = lines.map(({ lineId, fingerprint }) => {
        const quote = quotes.find((one) => one.lineId === lineId);
        if (quote?.fingerprint !== fingerprint) throw quoteChanged();
        if (quote.pending) throw speechPending();
        if (!quote.job) throw new ApiError(409, 'not_ready', quote.problem ?? '现在不能生成');
        return { ...quote.job, input: { ...quote.job.input, scenario } };
      });
      await submit(db, {
        requestId,
        workId: shot.work.id,
        userId: currentUser(request).id,
        agent: request.agent,
        recheck: async (trx) => {
          const now = await quoteSpeech(trx, runtime, await findShot(trx, id));
          return lines.every(({ lineId, fingerprint }) =>
            now.some((one) => one.lineId === lineId && one.fingerprint === fingerprint),
          );
        },
        jobs,
      });
    });
    if (isNew) reply.code(201);
    return readShotJobs(db, runtime, id);
  });

  app.post('/api/segments/:id/videos', async (request, reply): Promise<Job> => {
    const { id } = idParamsSchema.parse(request.params);
    const { requestId, fingerprint, mode, scenario } = videoSubmissionSchema.parse(request.body);
    const isNew = await submitOnce(db, requestId, async () => {
      const content = await readSegment(db, id);
      const { preview, job } = await quoteVideo(db, runtime, content);
      if (!job) {
        throw new ApiError(409, 'not_ready', `现在不能生成：${preview.problems.join('；')}`);
      }
      const choose = ({ offers }: SegmentPreview) =>
        mode ? offers.find((one) => one.mode === mode) : offers[0];
      const offer = choose(preview);
      if (!offer) {
        const message = `${preview.modelLabel} 没有这种生成方式，请重新选择`;
        throw new ApiError(400, 'invalid_input', message);
      }
      if (offer.fingerprint !== fingerprint) throw quoteChanged();
      await submit(db, {
        requestId,
        workId: content.workId,
        userId: currentUser(request).id,
        agent: request.agent,
        pending: content.videoModel.simulated ? [] : [{ segmentId: id, seen: job.seenIds }],
        recheck: async (trx) => {
          const now = await quoteVideo(trx, runtime, await readSegmentIn(trx, id));
          return choose(now.preview)?.fingerprint === fingerprint;
        },
        jobs: [
          {
            item: '',
            model: content.videoModel,
            providerId: job.providerId,
            kind: 'video',
            segmentId: id,
            shotId: job.shot.id,
            lineId: null,
            shotNumber: job.shot.number,
            input: withSeed(content.videoModel, { ...job.input, scenario }),
            estimatedCents: offer.cents,
            videoMode: offer.mode,
          },
        ],
      });
    });
    if (isNew) reply.code(201);
    const { id: jobId } = await db
      .selectFrom('jobs')
      .select('id')
      .where('request_id', '=', requestId)
      .executeTakeFirstOrThrow();
    return findJob(db, jobId);
  });

  app.get('/api/jobs/:id', async (request): Promise<Job> => {
    return findJob(db, idParamsSchema.parse(request.params).id);
  });

  /** 记下的时候刚好试完、回到排队的，再取消一次。 */
  const cancelSendingMusic = async (id: string, userId: string) =>
    (await transitions.cancelSending(db, id, userId)) || transitions.cancelQueued(db, id, userId);
  app.post('/api/jobs/:id/cancel', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    await requireApproved(db, request.agent, { ids: [job.id] });
    const userId = currentUser(request).id;
    if (job.status === 'submitted' && !job.canCancel && !job.cancelRequested) {
      const message = `${job.modelLabel} 没有取消接口，提交之后不能取消，生成好会按实际用量收费`;
      throw new ApiError(409, 'not_ready', message, { latest: job });
    }
    const accepted =
      job.status === 'cancelled' ||
      job.cancelRequested ||
      (await transitions.cancelQueued(db, job.id, userId)) ||
      // 机器没开时隔一会儿试一次，正好在试的时候点了取消：先记下，没有交成就不做了。
      (isMusicJob(job.kind) && (await cancelSendingMusic(job.id, userId))) ||
      (await transitions.requestCancel(db, job.id, userId));
    const latest = await findJob(db, job.id);
    // 只有还在排队的能取消。正在提交时不行，因为不知道供应商收到没有。
    if (!accepted && !latest.cancelRequested) throw movedOn(latest, '不能取消');
    return latest;
  });

  /** 一直查不到结果时，人决定不再等，不让它永远占着预算。 */
  app.post('/api/jobs/:id/stop-waiting', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    const { charged } = stopWaitingSchema.parse(request.body);
    if (!charged && job.canStopWaiting && job.mayStillCharge) {
      const message =
        '供应商没有取消接口，任务可能还在它那边，现在没有扣费不等于以后不会扣。可以先按已经扣费记账结束，以后有了结果再接着查，会按实际用量重新结算';
      throw new ApiError(409, 'not_ready', message, { latest: job });
    }
    const userId = currentUser(request).id;
    const stopped = job.canEnd
      ? await transitions.stopFree(
          db,
          { id: job.id, status: job.status, provider_job_id: job.providerJobId },
          '已经由人结束，不再等。机器还开着的话，会把这一条做完，想要的话可以点“接着查”',
          userId,
        )
      : await transitions.stopWaiting(db, job, charged, userId);
    const latest = await findJob(db, job.id);
    if (!stopped) throw movedOn(latest, '没有结束。请看过最新的情况再决定');
    return latest;
  });

  /** 由人结束之后，又想接着查：供应商没有取消接口，结束之后仍可能生成好并扣费。 */
  app.post('/api/jobs/:id/resume', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    const { providerJobId } = resumeSchema.parse(request.body);
    if (!job.canResume) throw movedOn(job, '不能接着查');
    if (!providerJobId && !job.providerJobId) {
      throw new ApiError(400, 'invalid_input', '请填写供应商编号');
    }
    const isNew = providerJobId !== undefined && providerJobId !== job.providerJobId;
    // 已经在查这个编号，没有要改的。
    if (!isNew && job.status === 'submitted') return job;
    if (isNew) await requireNobodyWaiting(db, job.id);
    const claim = isNew ? { providerJobId, account: await readAccount(db, job.id) } : null;
    const resumed = await transitions
      .resumeWaiting(db, job, claim, currentUser(request).id)
      .catch(explainTakenId);
    const latest = await findJob(db, job.id);
    if (!resumed) throw movedOn(latest, '没有接着查');
    return latest;
  });

  app.post('/api/jobs/:id/retry-download', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    const retried =
      job.status === 'downloading' ||
      (await transitions.retryDownload(db, job.id, currentUser(request).id));
    const latest = await findJob(db, job.id);
    if (!retried) throw movedOn(latest, '不需要重新下载');
    return latest;
  });

  /** 播放收到了、但没有通过检查的文件，决定能不能用。它还不是正式的媒体文件，没有 media_files 记录。 */
  app.get('/api/jobs/:id/received/:mediaId', async (request, reply) => {
    const { id, mediaId } = receivedParamsSchema.parse(request.params);
    const row = await db
      .selectFrom('received_results')
      .select('info')
      .where('job_id', '=', id)
      .where('media_id', '=', mediaId)
      .executeTakeFirst();
    if (!row?.info) throw new ApiError(404, 'not_found', '没有这个文件');
    return sendMedia(request, reply, media, { ...(row.info as ReceivedInfo), id: mediaId });
  });

  app.post('/api/jobs/:id/received', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    const decision = receivedDecisionSchema.parse(request.body);
    const userId = currentUser(request).id;
    const decided =
      decision.action === 'accept'
        ? job.result?.mediaId === decision.mediaId ||
          (await transitions.acceptReceived(db, job.id, decision.mediaId, userId))
        : await transitions.giveUpResult(db, job, userId);
    const latest = await findJob(db, job.id);
    if (!decided) throw movedOn(latest, '没有处理。请看过最新的情况再决定');
    return latest;
  });

  app.post('/api/jobs/:id/resolve', async (request): Promise<Job> => {
    const job = await findJob(db, idParamsSchema.parse(request.params).id);
    const resolution = resolutionSchema.parse(request.body);
    if (resolution.action === 'provider_id' && job.kind !== 'video') {
      throw new ApiError(400, 'invalid_input', '只有视频有供应商编号，别的不能接着查');
    }
    if (resolution.action === 'provider_id') await requireNobodyWaiting(db, job.id);
    const resolved = await transitions
      .resolveUnknown(db, job, resolution, currentUser(request).id, await readAccount(db, job.id))
      .catch(explainTakenId);
    const latest = await findJob(db, job.id);
    if (!resolved) throw movedOn(latest, '不用再处理');
    return latest;
  });

  /**
   * 供应商可能对应的请求，供人对照：在这个任务提交途中收到，时长和画幅相同，还不属于任何任务。
   * 仍然可能不止一个，所以不自动认领。
   */
  app.get('/api/jobs/:id/clues', async (request): Promise<VendorClue[]> => {
    const { id } = idParamsSchema.parse(request.params);
    const row = await db
      .selectFrom('jobs')
      .select(['kind', 'model', 'simulated', 'input'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw noJob();
    // 真实的 MAGI-2 没有列出任务的接口，只能请人到控制台找，见任务的 whereToFindId。
    if (row.kind !== 'video' || !row.simulated) return [];
    const { from, to } = await db
      .selectFrom('job_events')
      .select((eb) => [
        eb.fn.min('created_at').filterWhere('status', '=', 'submitting').as('from'),
        eb.fn.min('created_at').filterWhere('status', '=', 'unknown').as('to'),
      ])
      .where('job_id', '=', id)
      .executeTakeFirstOrThrow();
    if (!from || !to) return [];
    // 别的任务正在等编号时，从它开始提交之后收到的，可能就是它的，不列。
    const waiting = await readSubmitting(db, id);
    const isWaitedFor = (clue: VendorClue) =>
      waiting.some(({ since }) => since !== null && Date.parse(clue.receivedAt) >= since.getTime());
    const { durationSeconds, aspectRatio } = (row.input as VideoInput).request;
    const clues = (await listSimulatedVideos(db, { model: row.model, from, to })).filter(
      (clue) =>
        clue.durationSeconds === durationSeconds &&
        clue.aspectRatio === aspectRatio &&
        !isWaitedFor(clue),
    );
    if (clues.length === 0) return [];
    const known = await db
      .selectFrom('jobs')
      .select('provider_job_id')
      .where('simulated', '=', true)
      .where('model', '=', row.model)
      .where(
        'provider_job_id',
        'in',
        clues.map((clue) => clue.providerJobId),
      )
      .execute();
    return clues.filter((clue) => !known.some((job) => job.provider_job_id === clue.providerJobId));
  });
}

async function readHeld(db: Kysely<Database>, workId: string): Promise<WorkJobs['held']> {
  const { held } = await readHeldJobs(db, workId);
  return held.jobs.length > 0 ? held : null;
}

const receivedParamsSchema = idParamsSchema.extend({ mediaId: z.uuid() });

/** 正在提交、还没有拿到编号的其他视频任务，以及从什么时候开始的。 */
const readSubmitting = (db: Kysely<Database>, except: string) =>
  db
    .selectFrom('jobs')
    .innerJoin('job_events as event', (join) =>
      join.onRef('event.job_id', '=', 'jobs.id').on('event.status', '=', 'submitting'),
    )
    .select((eb) => ['jobs.id', 'jobs.shot_number', eb.fn.min('event.created_at').as('since')])
    .where('jobs.status', '=', 'submitting')
    .where('jobs.kind', '=', 'video')
    .where('jobs.id', '<>', except)
    .groupBy('jobs.id')
    .execute();

/** 正在提交的任务也还没有编号。这时填的编号可能是它的，填错就会取走它的结果。 */
async function requireNobodyWaiting(db: Kysely<Database>, except: string) {
  const [waiting] = await readSubmitting(db, except);
  if (!waiting) return;
  const message = `镜头 ${waiting.shot_number} 正在等供应商给编号，你填的可能是它的。请等它有了结果再填，一般不到一分钟`;
  throw new ApiError(409, 'not_ready', message);
}

/** 这个任务的供应商，现在的密钥属于哪个账户。人填的编号是在这个账户里找到的。模拟的为 null。 */
async function readAccount(db: Kysely<Database>, jobId: string): Promise<string | null> {
  const row = await db
    .selectFrom('jobs')
    .innerJoin('providers', 'providers.id', 'jobs.provider_id')
    .select(['providers.id', 'providers.protocol', 'providers.key_nonce'])
    .where('jobs.id', '=', jobId)
    .executeTakeFirst();
  return row ? accountOf(row) : null;
}

function explainTakenId(error: unknown): never {
  if (violatesUnique(error, 'jobs_one_pending_sound')) {
    const message = '同一段或者同一个地点正在做另一条，没有接着查。等那一条做完，或者先取消它';
    throw new ApiError(409, 'not_ready', message);
  }
  if (!violatesUnique(error, 'jobs_provider_job_unique')) throw error;
  throw new ApiError(409, 'invalid_input', '这个供应商编号已经属于另一个任务，请核对');
}

const readShotJobs = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  shotId: string,
): Promise<ShotJobs> =>
  readConsistently(db, async (snapshot) => {
    const shot = await findShot(snapshot, shotId);
    const segmentId = shot.segment.id;
    const spending = await readSpendingByShot(snapshot, [{ id: shot.id, segmentId }]);
    const quotes = await quoteSpeech(snapshot, runtime, shot);
    const content = await readSegmentIn(snapshot, segmentId);
    return {
      ...(await readCandidates(snapshot, segmentId, content)),
      retired: await readRetiredCandidates(snapshot, shot),
      lines: quotes.map(({ job, ...line }) => line),
      jobs: await readJobs(snapshot, { shotId: shot.id, segmentId }),
      spending: spending.get(shot.id) as SpendingByMode,
      budget: await readBudget(snapshot, shot.work.id),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });

async function findJob(db: Kysely<Database>, id: string): Promise<Job> {
  const [job] = await readJobs(db, { id });
  if (!job) throw noJob();
  return job;
}

const noJob = () => new ApiError(404, 'not_found', '没有这个任务');

const movedOn = (latest: Job, what: string) =>
  new ApiError(409, 'job_moved_on', `任务的状态已经变了，${what}`, { latest });
