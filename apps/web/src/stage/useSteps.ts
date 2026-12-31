import { useEffect, useRef, useState } from 'react';

/** 连着动同一样东西，隔得比这个短的算一步。拖一下、拨一下滑块会改很多次。 */
const SAME_STEP_MS = 800;
const STEPS_MAX = 50;

/**
 * 没有保存的修改能一步步撤回。edit 照常改，另外写明动的是哪一样。保存好了、换上了别处的内容，之前的就不能撤了：撤回去会变成
 * 又改了一次别人的。
 */
export function useSteps<F>(form: F, version: number, edit: (form: F) => void) {
  const [steps, setSteps] = useState<F[]>([]);
  const last = useRef({ what: '', at: 0 });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 版本变了就清空
  useEffect(() => {
    setSteps([]);
    last.current = { what: '', at: 0 };
  }, [version]);
  return {
    change: (what: string, next: F) => {
      const at = performance.now();
      const isSame = last.current.what === what && at - last.current.at < SAME_STEP_MS;
      last.current = { what, at };
      if (!isSame) setSteps((now) => [...now.slice(1 - STEPS_MAX), form]);
      edit(next);
    },
    canUndo: steps.length > 0,
    undo: () => {
      const before = steps.at(-1);
      if (before === undefined) return;
      last.current = { what: '', at: 0 };
      setSteps(steps.slice(0, -1));
      edit(before);
    },
  };
}

/** Ctrl+Z 或者 ⌘Z 撤回一步。写字的时候留给输入框自己。 */
export function useUndoKey(undo: (() => void) | null) {
  const now = useRef(undo);
  useEffect(() => {
    now.current = undo;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z') {
        return;
      }
      if ((event.target as HTMLElement).closest('textarea, input:not([type=range])')) return;
      if (!now.current || document.querySelector('[role=dialog], [role=alertdialog]')) return;
      event.preventDefault();
      now.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
