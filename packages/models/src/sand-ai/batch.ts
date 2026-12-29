import { FormData } from 'undici';
import {
  NeedsTopUpError,
  type QueryContext,
  type Receipt,
  RejectedError,
  type VideoStatus,
  type VideoSubmission,
  type VideoVendor,
} from '../video.ts';
import { type Ask, ID, notOurs, queryError, submitError, toBody, toStatus } from './answers.ts';
import { PAUSED_FOR_CREDITS } from './paused.ts';

const HOUR_MS = 60 * 60_000;
/**
 * 第一次提交之后，多久之内可以用同一个键自动再交。官方保证同一个键只建一次，但没有写键多久失效，
 * 所以只在很短的时间里这样做，超过了由人决定。见 ADR 0006。
 */
export const REPEAT_MS = HOUR_MS;

/**
 * 批量接口：便宜，但不保证什么时候好。一个任务就是一批，里面只有一行，用任务的编号对上。
 * 依据见 docs/research/magi-2-api.md 的“批量接口”。
 */
export function createBatchCalls(
  ask: Ask,
  { hours, submitMs, queryMs }: { hours: number; submitMs: number; queryMs: number },
): Pick<VideoVendor, 'submit' | 'query' | 'askReceived'> {
  /** 建一批，键就是任务的编号。 */
  function postBatch(jobId: string, lines: string[], signal?: AbortSignal) {
    const form = new FormData();
    form.append(
      'file',
      new Blob([`${lines.join('\n')}\n`], { type: 'application/x-ndjson' }),
      'input.jsonl',
    );
    form.append('completionWindow', `${hours}h`);
    return ask({
      method: 'POST',
      path: '/v2/batches',
      body: form,
      headers: { 'idempotency-key': jobId },
      timeoutMs: submitMs,
      ...(signal ? { signal } : {}),
    });
  }

  async function submit(submission: VideoSubmission) {
    const line = JSON.stringify({ custom_id: submission.jobId, body: toBody(submission) });
    const answer = await postBatch(submission.jobId, [line]);
    if (!answer.ok) throw submitError(answer);
    const id = String(answer.body.id ?? '');
    if (!ID.test(id)) throw new Error('供应商收下了，但没有返回批次编号');
    const expiresAt = toDate(answer.body.expiresAt) ?? new Date(Date.now() + hours * HOUR_MS);
    return { providerJobId: id, expiresAt };
  }

  /**
   * 没有列出批次的接口，只能用同一个键去问。官方写明：同一个键收过，就返回原来那一批；没有收过才新建，而参数
   * 不对的行只会失败，不扣费。所以交一份肯定生成不了的，写两行：我们真的只交一行，所以返回一共 1 行就是收到过
   * 的那一批，2 行就是这次的，也就是没有收到。没有收到时，这个键也被占住了，原来那一次晚到也不会再建。
   */
  async function askReceived(jobId: string, signal: AbortSignal): Promise<Receipt> {
    const body = { model: 'cancelled', parts: [] };
    const lines = [jobId, `${jobId}-2`].map((custom_id) => JSON.stringify({ custom_id, body }));
    const answer = await postBatch(jobId, lines, signal);
    if (!answer.ok) {
      const error = submitError(answer);
      // 拒绝了这一次，说明不了上一次。太频繁和 5xx 可以再问。
      if (error instanceof RejectedError || error instanceof NeedsTopUpError) {
        return { state: 'unclear' };
      }
      throw error;
    }
    const { id, totalCount, expiresAt } = answer.body;
    if (totalCount === lines.length) return { state: 'not_received' };
    if (totalCount !== 1 || !ID.test(String(id))) return { state: 'unclear' };
    const until = toDate(expiresAt);
    return { state: 'received', providerJobId: String(id), ...(until ? { expiresAt: until } : {}) };
  }

  /** 这一批的结果。还在写的时候也能读，可能还没有我们的那一行。 */
  async function readRow(id: string, jobId: string, signal: AbortSignal) {
    const answer = await ask({
      method: 'GET',
      path: `/v2/batches/${id}/result`,
      timeoutMs: queryMs,
      signal,
    });
    if (!answer.ok) throw queryError(answer);
    const rows = answer.lines();
    const own = rows.find((row) => row.custom_id === jobId);
    return { own, isForeign: !own && rows.length > 0 };
  }

  /** 单个任务的详情，能拿到新的下载链接。拿不到时返回 null。 */
  async function readTask(id: unknown, signal: AbortSignal): Promise<VideoStatus | null> {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const answer = await ask({
      method: 'GET',
      path: `/v2/generations/${id}`,
      timeoutMs: queryMs,
      signal,
    });
    return answer.ok ? toStatus(answer.body) : null;
  }

  /** 控制台里列出的可能是单个任务，不是批次。查不到批次时，再当作单个任务查一次。 */
  async function queryAsTask(
    id: string,
    signal: AbortSignal,
    context: QueryContext,
  ): Promise<VideoStatus> {
    const answer = await ask({
      method: 'GET',
      path: `/v2/generations/${id}`,
      timeoutMs: queryMs,
      signal,
    });
    if (answer.code === 'generation_not_found') return { status: 'not_found' };
    if (!answer.ok) throw queryError(answer);
    const reason = notOurs(answer.body, context);
    return reason ? { status: 'not_found', reason } : toStatus(answer.body);
  }

  async function query(
    id: string,
    signal: AbortSignal,
    context: QueryContext,
  ): Promise<VideoStatus> {
    const { jobId, freshLink } = context;
    if (!ID.test(id)) return { status: 'not_found' };
    const answer = await ask({
      method: 'GET',
      path: `/v2/batches/${id}`,
      timeoutMs: queryMs,
      signal,
    });
    if (answer.code === 'batch_not_found') return queryAsTask(id, signal, context);
    if (!answer.ok) throw queryError(answer);
    const { status, pause } = answer.body;
    const progress = (answer.body.progress ?? {}) as { completed?: number; running?: number };
    const isFinished = status === 'finished';
    // 人填的编号还没有记过期限，所以每次都带上。
    const until = toDate(answer.body.expiresAt);
    const deadline = until ? { expiresAt: until } : {};
    if (!isFinished && status !== 'running') throw new Error('供应商返回了不认识的状态');

    if (isFinished || Number(progress.completed) > 0) {
      const { own, isForeign } = await readRow(id, jobId, signal);
      // 人填错了编号，这一批是别的任务的。
      if (isForeign) return { status: 'not_found', reason: '这个编号是另一个任务的批次' };
      if (own) return readResult(own, signal, freshLink);
      if (isFinished) throw new Error('这一批已经结束，但结果里没有这个任务');
    }
    if (pause) {
      return {
        status: 'paused',
        reason:
          (pause as { reason?: unknown }).reason === 'insufficient_credits'
            ? PAUSED_FOR_CREDITS
            : '供应商暂停了这个任务，还没有扣费。它恢复之后会接着做并扣费，改过内容也一样，我们拦不住。请到官方控制台查看原因',
        ...deadline,
      };
    }
    return { status: Number(progress.running) > 0 ? 'running' : 'queued', ...deadline };
  }

  async function readResult(
    row: Record<string, unknown>,
    signal: AbortSignal,
    freshLink: boolean,
  ): Promise<VideoStatus> {
    const error = (row.error ?? {}) as { code?: unknown };
    const output = (row.output ?? {}) as { urlExpiresAt?: unknown };
    if (row.status === 'failed' && error.code === 'result_unavailable') {
      // 已经生成过，只是给不了文件。单个任务的详情里才有时长，有了它才能结算。
      const task = await readTask(row.task_id, signal);
      if (task?.status === 'succeeded') return task;
      return {
        status: 'unavailable',
        reason: '成片已经被供应商删除或下架，不确定有没有扣费，请到官方控制台的用量明细核对',
      };
    }
    const status = toStatus(row);
    if (status.status !== 'succeeded') return status;
    const isExpired = Date.parse(String(output.urlExpiresAt)) <= Date.now();
    if (!freshLink && !isExpired) return status;
    const task = await readTask(row.task_id, signal);
    return task?.status === 'succeeded' && task.resultUrl
      ? { ...status, resultUrl: task.resultUrl }
      : status;
  }

  return { submit, query, askReceived };
}

/** 供应商给的时间。没有或者读不懂时为 null。 */
function toDate(value: unknown): Date | null {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : new Date(time);
}
