import type { Shot } from '@green-fruit/shared';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

/** 页面上写了、还没有保存的一个镜头。 */
export interface UnsavedShot {
  id: string;
  number: number;
  /** 写的是什么。变了，之前问过的就不算了。 */
  content: string;
  saving: boolean;
  /** 上次没有存上的原因。 */
  problem: string;
  /** 做完了不等于存上了，存没存上看它还在不在。 */
  save: () => Promise<void>;
}

interface Editor {
  form: object;
  changed: boolean;
  saving: boolean;
  conflict: object | null;
  message: { kind: 'success' | 'error'; text: string } | null;
  save: () => Promise<void>;
}

let unsaved: readonly UnsavedShot[] = [];
const listeners = new Set<() => void>();
function update(next: readonly UnsavedShot[]) {
  unsaved = next;
  for (const listener of listeners) listener();
}

/**
 * 页面上没保存的镜头。报价和生成用的都是上次保存的内容，所以花钱之前要问清楚。
 * 右边一栏收起着也算：看不见，更容易忘。
 */
export const useUnsavedShots = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => unsaved,
  );

/** 登记这个镜头有没有没保存的内容。由 ShotProvider 放在里面，不显示什么。 */
export function ReportUnsaved({
  shot: { id, number },
  editors,
}: {
  shot: Pick<Shot, 'id' | 'number'>;
  editors: readonly Editor[];
}) {
  const latest = useRef(editors);
  const changed = editors.filter((editor) => editor.changed);
  const isUnsaved = changed.length > 0;
  const content = JSON.stringify(editors.map(({ form }) => form));
  const saving = editors.some((editor) => editor.saving);
  const problem = changed
    .map(({ conflict, message }) =>
      conflict ? '别人刚改过，要先选怎么处理' : message?.kind === 'error' ? message.text : '',
    )
    .filter(Boolean)
    .join('；');
  useLayoutEffect(() => {
    latest.current = editors;
  });
  useLayoutEffect(() => {
    if (!isUnsaved) return;
    const save = async () => {
      for (const editor of latest.current) {
        if (editor.changed && !editor.conflict) await editor.save();
      }
    };
    const own: UnsavedShot = { id, number, content, saving, problem, save };
    update([...unsaved, own]);
    return () => update(unsaved.filter((one) => one !== own));
  }, [isUnsaved, id, number, content, saving, problem]);
  return null;
}
