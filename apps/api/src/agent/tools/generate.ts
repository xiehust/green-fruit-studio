import { setTimeout as sleep } from 'node:timers/promises';
import {
  BATCH_CANDIDATES_MAX,
  type BatchProgress,
  type BatchQuote,
  type BatchTotal,
  batchScopeSchema,
  IMAGE_TARGET_LABELS,
  type ImageGeneration,
  type Job,
  jobStatusLabel,
  type ShotLink,
  type WorkJobs,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import { cut, pageOf, readTool, type Tool, writeTool } from './tool.ts';

const WAIT_MAX_SECONDS = 50;
const CHECK_EVERY_MS = 1000;

const scopeSchema = batchScopeSchema
  .optional()
  .describe(
    '给镜头生成时填：episode 一集、scene 一场，填 id；segments 选中的几段，填 ids（segmentId）',
  );
const shotFields = {
  scope: scopeSchema,
  speech: z.boolean().default(true).describe('补齐还没有的配音'),
  video: z.boolean().default(true).describe('补齐还没有的视频。台词要先有配音，所以可能要分两次'),
  remakeExpired: z.boolean().default(false).describe('可能过期的也再做一个'),
  candidates: z.int().min(1).max(BATCH_CANDIDATES_MAX).default(1).describe('每段出几个候选'),
};
const imageFields = {
  lookId: z.uuid().optional().describe('给这个造型出三视图时填'),
  locationId: z.uuid().optional().describe('给这个地点出全景时填'),
  count: z.int().min(1).max(4).default(1).describe('图出几张'),
};
type ShotOptions = z.output<z.ZodObject<typeof shotFields>>;
type ImageOptions = z.output<z.ZodObject<typeof imageFields>>;

const NEEDS_OWNER =
  '现在选的是真实的模型，不管收不收钱，你都还不能提交。请主人在网页上点，可以先用 show_owner 带他过去';

export const generateTools: Tool[] = [
  readTool({
    name: 'quote',
    title: '报价',
    description:
      '生成之前先报价：能做几个、多少钱、是模拟的还是真的花钱、哪些还不能做和为什么。只算，不提交。给镜头报价填 scope；给造型或地点的图报价填 lookId 或 locationId。',
    input: z.strictObject({ ...shotFields, ...imageFields }),
    run: async ({ call }, { lookId, locationId, count, ...options }) => {
      if (lookId || locationId) {
        const { state, target } = await readImageQuote(call, { lookId, locationId, count });
        const { model } = state;
        return {
          text:
            state.sourceProblem ??
            target.problem ??
            (model.simulated
              ? '是模拟的，不花钱。用 generate 提交。'
              : `会真的花钱，每张 ${yuan(target.cents)}。${NEEDS_OWNER}。`),
          data: {
            what: IMAGE_TARGET_LABELS[target.target],
            model: model.label,
            simulated: model.simulated,
            each: yuan(target.cents),
            existing: state.candidates.length,
          },
        };
      }
      const quote = await quoteShots(call, options);
      return { text: describeQuote(quote), data: summarize(quote) };
    },
  }),

  writeTool({
    name: 'generate',
    title: '提交生成或取消',
    description:
      '提交配音、视频或图片。现在只能提交模拟的，用来把流程走通；真实的会被拒绝，要请主人在网页上点。先用 quote 看过再提交，参数和报价时一样。提交之后用 check_jobs 看进度。要取消还没有开始的，只填 cancelBatchId 或 cancelJobId。',
    input: z.strictObject({
      ...shotFields,
      ...imageFields,
      cancelBatchId: z.uuid().optional(),
      cancelJobId: z.uuid().optional(),
    }),
    run: async (
      { call },
      { lookId, locationId, count, cancelBatchId, cancelJobId, ...options },
    ) => {
      if (cancelBatchId || cancelJobId) return cancel(call, { cancelBatchId, cancelJobId });
      const requestId = crypto.randomUUID();
      if (lookId || locationId) {
        const { state, target, url } = await readImageQuote(call, { lookId, locationId, count });
        if (!state.model.simulated) throw new ApiError(403, 'forbidden', NEEDS_OWNER);
        const problem = state.sourceProblem ?? target.problem;
        if (problem) throw new ApiError(409, 'not_ready', problem);
        const after = await call<ImageGeneration>('POST', `${url}/generated-images`, {
          requestId,
          fingerprint: target.fingerprint,
          target: target.target,
          manual: null,
          revise: null,
          carry: null,
          sheet: null,
          count,
        });
        // 接口给的是新的在前，换成编号的先后。
        const jobs = after.jobs.filter((job) => job.requestId === requestId).toReversed();
        return {
          text: `提交了 ${jobs.length} 张模拟的图。用 check_jobs 等结果，再用 view_candidates 看。`,
          data: { jobIds: jobs.map(({ id }) => id) },
          activity: {
            workId: jobs[0]?.workId ?? null,
            summary: `提交了 ${jobs.length} 张${IMAGE_TARGET_LABELS[target.target]}（模拟，没有花钱）`,
            target: lookId
              ? { page: 'look', id: lookId }
              : { page: 'location', id: locationId as string },
          },
        };
      }
      const quote = await quoteShots(call, options);
      if (quote.real.jobs > 0) throw new ApiError(403, 'forbidden', NEEDS_OWNER);
      if (!quote.fingerprint || quote.simulated.jobs === 0) {
        throw new ApiError(409, 'not_ready', `没有能做的。${describeBlocked(quote)}`);
      }
      const batch = await call<BatchProgress>('POST', '/api/batches', {
        ...options,
        requestId,
        fingerprint: quote.fingerprint,
      });
      const what = [
        batch.speech > 0 && `${batch.speech} 句配音`,
        batch.video > 0 && `${batch.video} 个视频`,
      ].filter(Boolean);
      const later = quote.items.filter((item) => item.included && item.videoLater).length;
      return {
        text: `提交了${what.join('、')}，都是模拟的。用 check_jobs 等结果。${
          later > 0 ? `有 ${later} 段这次只做配音，配音好了之后再提交一次，才会做视频。` : ''
        }`,
        data: { batchId: requestId, jobs: batch.jobs },
        activity: {
          workId: batch.workId,
          summary: `提交了${what.join('、')}（模拟，没有花钱）`,
          target: { page: 'jobs', workId: batch.workId },
        },
      };
    },
  }),

  readTool({
    name: 'check_jobs',
    title: '看进度，等结果',
    description:
      '看生成做到哪里。填 batchId（generate 返回的）、jobIds，或者 workId 看整部作品最近的。waitSeconds 填要等几秒，最多 50，有结果就马上回来；还没有好的，告诉主人在等什么，不要一直反复问。',
    input: z.strictObject({
      batchId: z.uuid().optional(),
      jobIds: z.array(z.uuid()).max(20).optional(),
      workId: z.uuid().optional(),
      waitSeconds: z.int().min(0).max(WAIT_MAX_SECONDS).default(0),
    }),
    run: async ({ call }, { batchId, jobIds, workId, waitSeconds }) => {
      const deadline = Date.now() + waitSeconds * 1000;
      for (;;) {
        const state = await readJobs(call, { batchId, jobIds, workId });
        if (state.unfinished === 0 || Date.now() >= deadline) {
          return {
            text:
              state.unfinished > 0
                ? `还有 ${state.unfinished} 个没有做完。`
                : state.failed > 0
                  ? `都有结果了，${state.failed} 个没有成功，原因见下面。`
                  : '都做好了。用 view_candidates 看候选，或者用 read_episode 看整集。',
            data: state.data,
          };
        }
        await sleep(CHECK_EVERY_MS);
      }
    },
  }),
];

// ---- 图片 ----

async function readImageQuote(
  call: Call,
  { lookId, locationId }: ImageOptions,
): Promise<{
  state: ImageGeneration;
  target: ImageGeneration['targets'][number];
  url: string;
}> {
  if (lookId && locationId) {
    throw new ApiError(400, 'invalid_input', 'lookId 和 locationId 只能填一个');
  }
  const url = lookId ? `/api/looks/${lookId}` : `/api/locations/${locationId}`;
  const state = await call<ImageGeneration>('GET', `${url}/image-generation`);
  const target = state.targets.find((one) => one.target === (lookId ? 'sheet' : 'wide'));
  if (!target) throw new ApiError(409, 'not_ready', '现在不能给它出图');
  return { state, target, url };
}

// ---- 镜头 ----

function quoteShots(call: Call, options: ShotOptions): Promise<BatchQuote> {
  if (!options.scope) {
    throw new ApiError(400, 'invalid_input', '给镜头生成要填 scope，给图填 lookId 或 locationId');
  }
  return call<BatchQuote>('POST', '/api/batches/quote', options);
}

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;
const numbersOf = (shots: readonly ShotLink[]) => shots.map(({ number }) => number).join('、');

function describeQuote(quote: BatchQuote): string {
  const { real, simulated } = quote;
  if (real.jobs + simulated.jobs === 0) return `没有能做的。${describeBlocked(quote)}`;
  if (real.jobs > 0) {
    const cost = real.cents > 0 ? `会真的花钱，共 ${yuan(real.cents)}` : '用的是真实的模型';
    return `里面有 ${real.jobs} 个${cost}。${NEEDS_OWNER}。`;
  }
  const short = simulated.leftCents !== null && simulated.leftCents < 0;
  return short
    ? '是模拟的，但是超过了作品的预算上限，要请主人改上限，或者少做几个。'
    : `都是模拟的，不花钱，共 ${simulated.jobs} 个。用 generate 提交，参数和这次一样。`;
}

const describeBlocked = ({ blocked, done }: BatchQuote): string =>
  [
    done > 0 && `${done} 段已经有了。`,
    ...blocked
      .slice(0, 5)
      .map(
        ({ shots, reasons }) =>
          `镜头 ${numbersOf(shots)}：${reasons.map(({ text }) => text).join('，')}。`,
      ),
    blocked.length > 5 && `另有 ${blocked.length - 5} 段。`,
  ]
    .filter(Boolean)
    .join('');

function summarize(quote: BatchQuote) {
  const total = ({ jobs, cents }: BatchTotal) => ({ jobs, total: yuan(cents) });
  const items = pageOf(
    quote.items.map((item) => ({
      shots: numbersOf(item.shots),
      segmentId: item.segmentId,
      speechLines: item.speech?.lines ?? 0,
      videos: item.video?.candidates ?? 0,
      model: item.video?.modelLabel,
      ...(item.videoLater ? { videoLater: true } : {}),
      ...(item.warnings.length > 0
        ? { warnings: item.warnings.map(({ text }) => cut(text, 100)) }
        : {}),
    })),
    1,
    3000,
  );
  const blocked = pageOf(
    quote.blocked.map(({ shots, reasons }) => ({
      shots: numbersOf(shots),
      why: reasons.slice(0, 4).map(({ text }) => cut(text, 100)),
    })),
    1,
    2500,
  );
  return {
    simulated: total(quote.simulated),
    real: total(quote.real),
    canDo: items.items,
    moreCanDo: quote.items.length - items.items.length,
    blocked: blocked.items,
    moreBlocked: quote.blocked.length - blocked.items.length,
    alreadyDone: quote.done,
    expired: quote.expired,
  };
}

async function cancel(
  call: Call,
  {
    cancelBatchId,
    cancelJobId,
  }: { cancelBatchId?: string | undefined; cancelJobId?: string | undefined },
) {
  if (cancelBatchId) {
    const { cancelled, submitted, progress } = await call<{
      cancelled: number;
      submitted: number;
      progress: BatchProgress;
    }>('POST', `/api/batches/${cancelBatchId}/cancel`);
    return {
      text: `取消了 ${cancelled} 个还没有开始的。${submitted > 0 ? `${submitted} 个已经开始，会做完。` : ''}`,
      activity: {
        workId: progress.workId,
        summary: `取消了 ${cancelled} 个还没有开始的模拟任务`,
        target: { page: 'jobs' as const, workId: progress.workId },
      },
    };
  }
  const job = await call<Job>('POST', `/api/jobs/${cancelJobId}/cancel`);
  return {
    text: '取消了。',
    activity: {
      workId: job.workId,
      summary: '取消了一个还没有开始的模拟任务',
      target: { page: 'jobs' as const, workId: job.workId },
    },
  };
}

// ---- 进度 ----

const FINISHED: ReadonlySet<Job['status']> = new Set(['succeeded', 'failed', 'cancelled']);

async function readJobs(
  call: Call,
  {
    batchId,
    jobIds,
    workId,
  }: { batchId?: string | undefined; jobIds?: string[] | undefined; workId?: string | undefined },
): Promise<{ unfinished: number; failed: number; data: object }> {
  if (batchId) {
    const batch = await call<BatchProgress>('GET', `/api/batches/${batchId}`);
    const { queued, submitted, attention, failed, succeeded, cancelled, problem } = batch;
    return {
      unfinished: queued + submitted,
      failed: failed + attention,
      data: { queued, running: submitted, succeeded, failed, cancelled, attention, problem },
    };
  }
  let jobs: Job[];
  if (jobIds && jobIds.length > 0) {
    jobs = [];
    for (const id of jobIds) jobs.push(await call<Job>('GET', `/api/jobs/${id}`));
  } else {
    if (!workId) throw new ApiError(400, 'invalid_input', '请填 batchId、jobIds 或者 workId');
    jobs = (await call<WorkJobs>('GET', `/api/works/${workId}/jobs`)).jobs.slice(0, 20);
  }
  return {
    unfinished: jobs.filter(({ status }) => !FINISHED.has(status)).length,
    failed: jobs.filter(({ status }) => status === 'failed').length,
    data: {
      jobs: pageOf(
        jobs.map((job) => ({
          jobId: job.id,
          kind: job.kind,
          state: jobStatusLabel(job),
          simulated: job.simulated,
          ...(job.shotNumber === null ? {} : { shot: job.shotNumber }),
          ...(job.text ? { about: cut(job.text, 60) } : {}),
          ...(job.problem ? { problem: cut(job.problem, 150) } : {}),
        })),
        1,
      ).items,
    },
  };
}
