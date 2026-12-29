import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ApiFailure, api } from './api.ts';
import { useUnsaved } from './unsaved.tsx';
import { contains, sameContent } from './useVersionedForm.ts';

/**
 * 新建一项内容。同一页始终用同一个请求编号，没收到回答时再点一次也不会重复建。
 *
 * form 是表单里现在的全部内容。和刚打开时不同，就算写到一半，离开前会先确认；建好后不再问。
 * 没有表单、点一下就新建的，传 null。
 */
export function useCreate<T extends object>(url: string, form: unknown) {
  /** 不需要确认就能丢掉的内容：刚打开时的，或者已经建好的。 */
  const [settled, setSettled] = useState(form);
  useUnsaved(!sameContent(form, settled));
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const [requestId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState('');
  /** 之前那次其实已经建好，但内容和现在填的不同。 */
  const [earlier, setEarlier] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  /** 发出去但没收到回答的那几次。其中一次可能已经建好了。 */
  const unsure = useRef<{ form: unknown; matches: (created: T) => boolean }[]>([]);

  /**
   * 建好后返回它。没建成，或建好的内容和这次填的不同，返回 null，原因由 CreateProblems 显示。
   * 等待时用户已经离开这一页，也返回 null，不再把人带走。
   */
  async function create(
    content: object,
    {
      secrets = {},
      matches = (created) => contains(created, content),
    }: {
      /** 一起发出去，但接口不会原样返回的内容，例如密钥。 */
      secrets?: object;
      /** 建好的是不是这次填的。接口会整理内容、不能直接比较时才要写。 */
      matches?: (created: T) => boolean;
    } = {},
  ): Promise<T | null> {
    setBusy(true);
    setProblem('');
    // 201 表示就是这一次建好的；200 表示之前那次已经建好，返回的是那时的内容。
    let isNew = false;
    try {
      const created = await api<T>('POST', url, {
        body: { requestId, ...content, ...secrets },
        onStatus: (status) => {
          isNew = status === 201;
        },
      });
      if (left.current) return null;
      // 密钥之类的看不到，只能从表单里的记号知道：如果可能是另一次建好的，就不能说是这次填的。
      const isEarlier = unsure.current.some(
        (attempt) => attempt.matches(created) && !sameContent(attempt.form, form),
      );
      if (isNew || (matches(created) && !isEarlier)) {
        // 调用的页面接着就会跳转，要立即生效，否则会被当成还没保存而拦住。
        flushSync(() => setSettled(form));
        return created;
      }
      setEarlier(created);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) unsure.current.push({ form, matches });
      setProblem(
        error.uncertain
          ? `不确定有没有建好，请再点一次刚才的按钮，不会重复建：${error.message}`
          : `没有新建成功：${error.message}`,
      );
    }
    setBusy(false);
    return null;
  }

  return { create, busy, problem, setProblem, earlier };
}
