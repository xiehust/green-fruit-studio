import type { RecordsPlace } from '@green-fruit/shared';
import { useState } from 'react';
import { ApiFailure } from './api.ts';

/** 执行一次可以重复的操作，例如停用、移动和删除，并说明没有成功的原因。 */
export function useAction() {
  const [problem, setProblem] = useState('');
  /** 要先去别处处理才能做时，去哪里。 */
  const [place, setPlace] = useState<RecordsPlace | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(what: string, action: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    setPlace(null);
    try {
      await action();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setPlace(error.place ?? null);
      setProblem(
        error.uncertain
          ? `不确定有没有${what}，请再试一次：${error.message}`
          : `没有${what}：${error.message}`,
      );
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, problem, place };
}

/** 删除时，内容已经不在也算成功：上次其实已经删掉了，只是没收到回答。 */
export function ignoreNotFound(error: unknown) {
  if (!(error instanceof ApiFailure && error.code === 'not_found')) throw error;
}
