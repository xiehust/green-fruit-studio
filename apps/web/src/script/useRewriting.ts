import {
  applyOperations,
  type BreakdownOperation,
  OperationError,
  shotsOf,
} from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '../ui/Dialog.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { describeStep } from './lost.ts';
import type { ShotDraft } from './ShotForm.tsx';
import { NO_EDITS } from './shot-edits.ts';
import type { BreakdownEditor } from './useBreakdown.ts';

/** 正在改写的镜头。写了一半时，会让它关掉或者消失的操作都先问；在别处没了的，把写的内容留下来。 */
export function useRewriting({ content, source, run }: BreakdownEditor) {
  const ask = useConfirm();
  const [opened, setOpened] = useState<{ shotId: string; lineId: string | undefined } | null>(null);
  const [isDirty, setDirty] = useState(false);
  /** 镜头已经不在了，主人写过、没有存上的内容。 */
  const [orphan, setOrphan] = useState<string[] | null>(null);
  const draft = useRef<ShotDraft | null>(null);
  /** 写的时候，拆分稿是什么样。镜头没了之后要用它说清楚写的是什么。 */
  const written = useRef(content);
  useUnsaved(isDirty || orphan !== null);

  const shots = shotsOf(content);
  const number = shots.findIndex((shot) => shot.id === opened?.shotId) + 1;
  const isGone = opened !== null && number === 0;

  const now = useRef({ content, opened, isDirty, number });
  now.current = { content, opened, isDirty, number };

  const close = useCallback(() => {
    draft.current = null;
    setDirty(false);
    setOpened(null);
  }, []);
  useEffect(() => {
    if (!isGone) return;
    const lost = draft.current;
    if (lost?.dirty) {
      const steps = describeStep(source, written.current, lost.operations);
      // 上一次的还没有看过时接在后面，不能换掉。
      setOrphan((before) => [...(before ?? []), ...steps]);
    }
    close();
  }, [isGone, source, close]);

  const onDraft = useCallback((next: ShotDraft) => {
    draft.current = next;
    written.current = now.current.content;
    setDirty(next.dirty);
  }, []);

  /** 写了一半时先问，同意不要了才返回 true，并且关掉表单。 */
  const leave = useCallback(async () => {
    if (!now.current.isDirty) return true;
    const confirmed = await ask({
      title: `镜头 ${now.current.number} 还没有改完`,
      body: '写的内容还没有点“改好了”，继续就没有了。',
      confirm: '不要写的了，继续',
      cancel: '接着改写',
      danger: true,
    });
    if (confirmed) close();
    return confirmed;
  }, [ask, close]);

  /** 打开一个镜头来改写。已经打开的只移动焦点。 */
  const open = useCallback(
    async (shotId: string, lineId?: string) => {
      if (now.current.opened?.shotId !== shotId) {
        if (!(await leave())) return;
        draft.current = null;
      }
      setOpened({ shotId, lineId });
    },
    [leave],
  );

  /** 做一步，做成了再做 then。会让正在改写的镜头消失时先问。 */
  const act = useCallback(
    async (operations: BreakdownOperation[], then?: () => void) => {
      const { isDirty: dirty, opened: at, content: before } = now.current;
      if (dirty && at) {
        const isRemoved = () => {
          try {
            const after = applyOperations(source, before, operations);
            return shotsOf(after).every((shot) => shot.id !== at.shotId);
          } catch (error) {
            // 做不了的，由 run 说明原因。
            if (!(error instanceof OperationError)) throw error;
            return false;
          }
        };
        if (isRemoved() && !(await leave())) return;
      }
      if (run(operations)) then?.();
    },
    [source, run, leave],
  );

  return {
    opened: isGone ? null : opened,
    isDirty: isDirty && !isGone,
    /** 接着上次填的。 */
    edits: draft.current?.edits ?? NO_EDITS,
    orphan,
    dismissOrphan: useCallback(() => setOrphan(null), []),
    onDraft,
    open,
    close,
    leave,
    act,
  };
}
export type Rewriting = ReturnType<typeof useRewriting>;
