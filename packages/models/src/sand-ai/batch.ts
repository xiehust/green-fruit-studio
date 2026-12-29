import { FormData } from 'undici';
import type { QueryContext, VideoStatus, VideoSubmission, VideoVendor } from '../video.ts';
import { type Ask, describe, ID, submitError, toBody, toStatus } from './answers.ts';

const HOUR_MS = 60 * 60_000;
/**
 * 第一次提交之后，多久之内可以用同一个键自动再交。官方保证同一个键只建一次，但没有写键多久失效，
 * 所以只在很短的时间里这样做，超过了由人决定。见 ADR 0006。
 */
const REPEAT_MS = HOUR_MS;

/**
 * 批量接口：便宜，但不保证什么时候好。一个任务就是一批，里面只有一行，用任务的编号对上。
 * 依据见 docs/research/magi-2-api.md 的“批量接口”。
 */
export function createBatchCalls(
  ask: Ask,
  { hours, submitMs, queryMs }: { hours: number; submitMs: number; queryMs: number },
): Pick<VideoVendor, 'submit' | 'query'> {
  async function submit(submission: VideoSubmission) {
    const line = JSON.stringify({ custom_id: submission.jobId, body: toBody(submission) });
    const form = new FormData();
    form.append('file', new Blob([`${line}\n`], { type: 'application/x-ndjson' }), 'input.jsonl');
    form.append('completionWindow', `${hours}h`);
    const answer = await ask({
      method: 'POST',
      path: '/v2/batches',
      body: form,
      headers: { 'idempotency-key': submission.jobId },
      timeoutMs: submitMs,
    });
    if (!answer.ok) throw submitError(answer);
    const id = String(answer.body.id ?? '');
    if (!ID.test(id)) throw new Error('供应商收下了，但没有返回批次编号');
    const expiresAt = new Date(String(answer.body.expiresAt));
    return {
      providerJobId: id,
      expiresAt: Number.isNaN(expiresAt.getTime())
        ? new Date(Date.now() + hours * HOUR_MS)
        : expiresAt,
    };
  }

  /** 这一批的结果。还在写的时候也能读，可能还没有我们的那一行。 */
  async function readRow(id: string, jobId: string, signal: AbortSignal) {
    const answer = await ask({
      method: 'GET',
      path: `/v2/batches/${id}/result`,
      timeoutMs: queryMs,
      signal,
    });
    if (!answer.ok) throw new Error(describe(answer));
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

  async function query(
    id: string,
    signal: AbortSignal,
    { jobId, freshLink }: QueryContext,
  ): Promise<VideoStatus> {
    if (!ID.test(id)) return { status: 'not_found' };
    const answer = await ask({
      method: 'GET',
      path: `/v2/batches/${id}`,
      timeoutMs: queryMs,
      signal,
    });
    if (answer.code === 'batch_not_found') return { status: 'not_found' };
    if (!answer.ok) throw new Error(describe(answer));
    const { status, pause } = answer.body;
    const progress = (answer.body.progress ?? {}) as { completed?: number; running?: number };
    const isFinished = status === 'finished';
    if (!isFinished && status !== 'running') throw new Error('供应商返回了不认识的状态');

    if (isFinished || Number(progress.completed) > 0) {
      const { own, isForeign } = await readRow(id, jobId, signal);
      // 人填错了编号，这一批是别的任务的。
      if (isForeign) return { status: 'not_found' };
      if (own) return readResult(own, signal, freshLink);
      if (isFinished) throw new Error('这一批已经结束，但结果里没有这个任务');
    }
    if (pause) {
      return {
        status: 'paused',
        reason:
          (pause as { reason?: unknown }).reason === 'insufficient_credits'
            ? 'Sand.ai 账户余额不足，已经暂停，还没有扣费。充值之后会自动继续；到期还没有充值，就算过期，不收费'
            : '供应商暂停了这个任务，还没有扣费。请到官方控制台查看原因',
      };
    }
    return { status: Number(progress.running) > 0 ? 'running' : 'queued' };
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
      throw new Error('成片已经被供应商删除或下架，不确定有没有扣费，请到官方控制台的用量明细核对');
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

  return { submit, query };
}

/** 哪个账户的键。换了密钥可能就换了账户，同一个键在另一个账户里会再建一次。 */
export const repeatableFor = (account: string): NonNullable<VideoVendor['repeatable']> => ({
  forMs: REPEAT_MS,
  account,
});
