import { useState } from 'react';
import { ApiFailure, api } from './api.ts';
import { contains } from './useVersionedForm.ts';

/** 新建一项内容。同一页始终用同一个请求编号，没收到回答时再点一次也不会重复建。 */
export function useCreate<T extends object>(url: string) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState('');
  /** 之前那次其实已经建好，但内容和现在填的不同。 */
  const [earlier, setEarlier] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);

  /** 建好后返回它；没建成，或建好的内容和这次填的不同，返回 null，原因由 CreateProblems 显示。 */
  async function create(content: object): Promise<T | null> {
    setBusy(true);
    setProblem('');
    try {
      const created = await api<T>('POST', url, { body: { requestId, ...content } });
      if (contains(created, content)) return created;
      setEarlier(created);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(
        error.uncertain
          ? `不确定有没有建好，请再点一次“新建”，不会重复建：${error.message}`
          : `没有新建成功：${error.message}`,
      );
    }
    setBusy(false);
    return null;
  }

  return { create, busy, problem, setProblem, earlier };
}
