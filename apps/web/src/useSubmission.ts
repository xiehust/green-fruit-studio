import type { Job } from '@green-fruit/shared';
import { useLayoutEffect, useRef, useState } from 'react';
import { ApiFailure, api } from './api.ts';

/** 没收到回答的那一次提交。 */
interface Attempt {
  requestId: string;
  body: object;
  /** 提交的是什么、多少钱，例如“实时，2.50 元”。 */
  what: string;
  /** 会真的花钱。 */
  isReal: boolean;
  reason: string;
}

/** 上一次没收到回答时，现在知道的情况。 */
export interface Unconfirmed {
  requestId: string;
  what: string;
  isReal: boolean;
  reason: string;
  /**
   * unsure：还不知道。landed：已经在任务记录里找到，确定提交成功了。
   * dropped：真的查过，没有找到，人也不要它了。之后又找到时变成 landed。
   */
  state: 'unsure' | 'landed' | 'dropped';
  /** 原样再发一次。服务器认得请求编号，不会多提交一份。 */
  resend: () => Promise<void>;
  /** 不要那一份了。先重新读取一次，其实成功了就会说明；没有读到就不算。 */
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
  /** 提交之后重新读取任务和报价，返回有没有真的读到。 */
  read: () => Promise<boolean>,
  /** 服务器收下了，不管是第一次还是再试的。 */
  onAccepted?: (requestId: string) => void,
  /** 现在的预算和花费。变了之后，“超过预算”那句里写的数就不对了，不再显示。 */
  budgetKey = '',
) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [isDropped, setDropped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  /** 因为超过预算没有提交时，是照着怎样的预算说的。 */
  const [overBudgetAt, setOverBudgetAt] = useState<string | null>(null);
  const budget = useRef(budgetKey);
  useLayoutEffect(() => {
    budget.current = budgetKey;
  }, [budgetKey]);
  const landed = attempt !== null && jobs.some((job) => job.requestId === attempt.requestId);

  async function send(next: Omit<Attempt, 'reason'>, isAgain = false) {
    setBusy(true);
    setProblem('');
    let isOverBudget = false;
    let unknown: Attempt | null = null;
    let refused = '';
    let accepted = false;
    try {
      await api('POST', url, { body: { requestId: next.requestId, ...next.body } });
      accepted = true;
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      const { uncertain, message } = error;
      if (uncertain) unknown = { ...next, reason: message };
      // 现在选的可能已经不是那一份，所以写明说的是哪一份。
      else refused = isAgain ? `上次那一份（${next.what}）没有提交：${message}` : message;
      isOverBudget = error.code === 'over_budget';
    }
    // 先重新读取，多半马上就知道其实成功了，不用先说“不确定”。没有读到时不能再提交，见 stale。
    await read();
    setProblem(refused);
    setOverBudgetAt(isOverBudget ? budget.current : null);
    setAttempt(unknown);
    setDropped(false);
    setBusy(false);
    if (accepted) onAccepted?.(next.requestId);
  }
  async function drop() {
    setBusy(true);
    if (await read()) setDropped(true);
    else {
      const reason = '还是连不上，没有查到上次的结果，请稍后再试';
      setAttempt((now) => now && { ...now, reason });
    }
    setBusy(false);
  }

  const state = landed ? 'landed' : isDropped ? 'dropped' : 'unsure';
  const unconfirmed: Unconfirmed | null = attempt && {
    requestId: attempt.requestId,
    what: attempt.what,
    isReal: attempt.isReal,
    reason: attempt.reason,
    state,
    resend: () => send(attempt, true),
    drop,
  };
  return {
    submit: (body: object, { what, isReal }: { what: string; isReal: boolean }) =>
      send({ requestId: crypto.randomUUID(), body, what, isReal }),
    busy,
    problem: overBudgetAt !== null && overBudgetAt !== budgetKey ? '' : problem,
    unconfirmed,
    /** 上一次的结果已经弄清、也给人看过了，不用再提。还没有弄清时没有作用。 */
    settle: () => {
      if (state !== 'unsure') setAttempt(null);
    },
    /** 还没有弄清上一次的结果，不能提交别的。 */
    blocked: unconfirmed?.state === 'unsure',
  };
}
