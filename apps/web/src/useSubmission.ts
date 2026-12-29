import type { Job } from '@green-fruit/shared';
import { useState } from 'react';
import { ApiFailure, api } from './api.ts';

/** 没收到回答的那一次提交。 */
interface Attempt {
  requestId: string;
  body: object;
  /** 提交的是什么、多少钱，例如“实时，2.50 元”。 */
  what: string;
  reason: string;
}

/** 上一次没收到回答时，现在知道的情况。 */
export interface Unconfirmed {
  what: string;
  reason: string;
  /** 已经在任务记录里找到，确定提交成功了。 */
  landed: boolean;
  /** 原样再发一次。服务器认得请求编号，不会多提交一份。 */
  resend: () => Promise<void>;
  /** 不要那一份了。先重新读取一次，其实成功了就会说明。 */
  drop: () => Promise<void>;
}

/**
 * 提交会花钱的请求。每次都用新的请求编号；没收到回答时，把那一次的内容原样留着，弄清结果之前不能提交
 * 别的：服务器对同一个编号只认第一次的内容，换了内容再发，页面写的金额就和真正提交的不一样。
 */
export function useSubmission(
  url: string,
  /** 现在的任务，用来认出上一次其实成功了。 */
  jobs: readonly Pick<Job, 'requestId'>[],
  onSettled: () => Promise<void>,
) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  /** 不要的那一次。之后又出现在记录里，照样要说明。 */
  const [isDropped, setDropped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const landed = attempt !== null && jobs.some((job) => job.requestId === attempt.requestId);

  async function send(next: Omit<Attempt, 'reason'>) {
    setBusy(true);
    setProblem('');
    let unknown: Attempt | null = null;
    try {
      await api('POST', url, { body: { requestId: next.requestId, ...next.body } });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) unknown = { ...next, reason: error.message };
      else setProblem(error.message);
    }
    // 先重新读取，多半马上就知道其实成功了，不用先说“不确定”。
    await onSettled();
    setAttempt(unknown);
    setDropped(false);
    setBusy(false);
  }
  async function drop() {
    setBusy(true);
    await onSettled();
    setDropped(true);
    setBusy(false);
  }

  const isShown = landed || !isDropped;
  const unconfirmed: Unconfirmed | null =
    attempt && isShown
      ? {
          what: attempt.what,
          reason: attempt.reason,
          landed,
          resend: () => send(attempt),
          drop,
        }
      : null;
  return {
    submit: (body: object, what: string) => send({ requestId: crypto.randomUUID(), body, what }),
    busy,
    problem,
    unconfirmed,
    /** 还没有弄清上一次的结果，不能提交别的。 */
    blocked: unconfirmed !== null && !landed,
  };
}
