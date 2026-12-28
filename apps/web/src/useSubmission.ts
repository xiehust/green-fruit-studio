import { useState } from 'react';
import { ApiFailure, api } from './api.ts';

/**
 * 提交会花钱的请求。没收到回答时保留请求编号，再点一次不会重复提交；得到明确的回答后换新的编号，
 * 所以可以接着提交下一个。
 */
export function useSubmission(url: string, onSettled: () => Promise<void>) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function submit(body: object) {
    setBusy(true);
    setProblem('');
    try {
      await api('POST', url, { body: { requestId, ...body } });
      setRequestId(crypto.randomUUID());
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) {
        setProblem(`不确定有没有提交成功，请再点一次，不会重复提交：${error.message}`);
      } else {
        setRequestId(crypto.randomUUID());
        setProblem(error.message);
      }
    }
    await onSettled();
    setBusy(false);
  }
  return { submit, busy, problem };
}
