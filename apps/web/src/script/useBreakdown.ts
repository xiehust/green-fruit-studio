import type { Breakdown } from '@green-fruit/shared';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocked } from '../ui/locked.ts';
import { useUnsaved } from '../unsaved.tsx';
import { BreakdownEditing } from './breakdown-editing.ts';

/** 修改一份拆分稿。onGone：它读不到了，页面要重新读取。 */
export function useBreakdown(loaded: Breakdown, onGone: () => void) {
  // 作品归档了，和确认过的一样只能看。
  const isLocked = useLocked(false);
  const [editing] = useState(() => new BreakdownEditing(loaded));
  const state = useSyncExternalStore(editing.subscribe, editing.getState);
  const { gone, queue, lost, saved } = state;
  // 没看过的提示里有主人写的字，离开就没有了。
  useUnsaved(queue.length > 0 || lost !== null);
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  const { source, isReverting, canUndo, canRedo, isUndoBlocked, run, tryRun, revert, undo, redo } =
    editing;
  const { resend, redoLost, dismissLost, dismissProblem, settle, adopt, isSettled } = editing;
  return {
    ...state,
    source,
    readOnly: saved.confirmed !== null || isLocked,
    isReverting,
    canUndo,
    canRedo,
    isUndoBlocked,
    run,
    tryRun,
    revert,
    undo,
    redo,
    resend,
    redoLost,
    dismissLost,
    dismissProblem,
    settle,
    adopt,
    isSettled,
  };
}
export type BreakdownEditor = ReturnType<typeof useBreakdown>;
