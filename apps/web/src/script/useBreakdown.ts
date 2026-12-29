import {
  applyOperations,
  type Breakdown,
  type BreakdownContent,
  type BreakdownOperation,
  describeOperations,
  OperationError,
  readSource,
} from '@green-fruit/shared';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { useUnsaved } from '../unsaved.tsx';
import { share } from './share.ts';

/** 已经显示出来、还没有存好的一步。 */
interface Step {
  /** 重试时不变，靠它认出是不是自己存的。 */
  saveId: string;
  operations: BreakdownOperation[];
}

/** 没有存下的几步，以及能不能再试。 */
export interface Trouble {
  text: string;
  /** resend：没收到回答，内容还在，重新发一次。redo：别处刚改过，在最新的上面再做一次。 */
  retry: 'resend' | 'redo' | null;
}

interface State {
  /** 服务器上最新的一版。 */
  saved: Breakdown;
  /** 现在显示的内容，已经包括还没存好的几步。 */
  content: BreakdownContent;
  queue: Step[];
  trouble: Trouble | null;
  /** 正在退回，等结果时不能改。 */
  reverting: boolean;
  /** 可以撤销和重做的各版，以及现在在哪一版。 */
  timeline: number[];
  position: number;
}

const start = (saved: Breakdown): State => ({
  saved,
  content: saved.content,
  queue: [],
  trouble: null,
  reverting: false,
  timeline: Array.from({ length: saved.version }, (_, index) => index + 1),
  position: saved.version - 1,
});

/**
 * 修改一份拆分稿。每一步马上显示，再依次发给服务器，服务器用同样的规则再算一遍。
 * onGone：它在别处被确认或者读不到了，页面要重新读取。
 */
export function useBreakdown(loaded: Breakdown, onGone: () => void) {
  const [state, setState] = useState(() => start(loaded));
  // 异步的发送要看到最新的状态，所以另存一份。只在 update 里改。
  const latest = useRef(state);
  const update = useCallback((change: Partial<State>) => {
    latest.current = { ...latest.current, ...change };
    setState(latest.current);
  }, []);
  const source = useMemo(() => readSource(loaded.paragraphs), [loaded.paragraphs]);
  const sending = useRef<Promise<void> | null>(null);
  /** 别处改过时，没有存下的那几步。 */
  const lost = useRef<BreakdownOperation[]>([]);
  useUnsaved(state.queue.length > 0);

  const accept = useCallback(
    (saved: Breakdown) => {
      const { content, queue, timeline, position } = latest.current;
      const rest = queue.slice(1);
      update({
        saved,
        queue: rest,
        // 后面还有没存的，显示的已经比这一版新。
        content: rest.length > 0 ? content : share(content, saved.content),
        timeline: [...timeline.slice(0, position + 1), saved.version],
        position: position + 1,
      });
    },
    [update],
  );

  /** 说明没有存下的原因。返回 true 表示其实已经存好了。 */
  const explain = useCallback(
    (error: unknown, saveId: string): Breakdown | null => {
      if (!(error instanceof ApiFailure)) throw error;
      const current = latest.current;
      const newest = error.latest as Breakdown | undefined;
      if (error.code === 'version_conflict' && newest) {
        // 上一次其实存好了，只是没收到回答。
        if (newest.saveId === saveId) return newest;
        lost.current = current.queue.flatMap((step) => step.operations);
        const what =
          lost.current.length > 0 ? `“${describeOperations(lost.current)}”` : '刚才的操作';
        update({
          ...start(newest),
          content: share(current.content, newest.content),
          trouble: {
            text: `这份拆分稿刚在别处改过，${what}没有保存。现在显示的是最新的内容`,
            retry: lost.current.length > 0 ? 'redo' : null,
          },
        });
      } else if (error.uncertain) {
        update({
          trouble: { text: `修改还没有保存：${error.message}`, retry: 'resend' },
        });
      } else {
        update({
          ...start(current.saved),
          trouble: { text: `没有保存：${error.message}`, retry: null },
        });
        if (error.code === 'already_confirmed' || error.code === 'not_found') onGone();
      }
      return null;
    },
    [update, onGone],
  );

  const send = useCallback(() => {
    sending.current ??= (async () => {
      while (true) {
        const { saved, queue, trouble } = latest.current;
        const [step] = queue;
        if (!step || trouble) break;
        const { saveId, operations } = step;
        try {
          const body = { version: saved.version, saveId, operations };
          accept(await api<Breakdown>('PATCH', `/api/breakdowns/${saved.id}`, { body }));
        } catch (error) {
          const actuallySaved = explain(error, saveId);
          if (actuallySaved) accept(actuallySaved);
        }
      }
    })().finally(() => {
      sending.current = null;
    });
    return sending.current;
  }, [accept, explain]);

  /** 做一步。做不了时说明原因，返回 false。 */
  const run = useCallback(
    (operations: BreakdownOperation[]): boolean => {
      const { content, queue, trouble, reverting } = latest.current;
      if (reverting || trouble?.retry === 'resend') return false;
      try {
        const next = applyOperations(source, content, operations);
        update({
          content: share(content, next),
          queue: [...queue, { saveId: crypto.randomUUID(), operations }],
          trouble: null,
        });
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        update({ trouble: { text: error.message, retry: null } });
        return false;
      }
      void send();
      return true;
    },
    [source, update, send],
  );

  const retry = useCallback(() => {
    const wanted = latest.current.trouble?.retry;
    update({ trouble: null });
    if (wanted === 'redo') run(lost.current);
    if (wanted === 'resend') void send();
  }, [update, run, send]);

  /** 退回到某一版。撤销和重做只是换位置，从历史里选的算新的一步。 */
  const revert = useCallback(
    async (to: number, position?: number) => {
      await sending.current;
      const { saved, queue, trouble, reverting, timeline, content } = latest.current;
      if (queue.length > 0 || trouble?.retry || reverting) return;
      update({ reverting: true, trouble: null });
      const saveId = crypto.randomUUID();
      const finish = (next: Breakdown) =>
        update({
          saved: next,
          content: share(content, next.content),
          ...(position === undefined
            ? {
                timeline: [...timeline.slice(0, latest.current.position + 1), next.version],
                position: latest.current.position + 1,
              }
            : { position }),
        });
      try {
        finish(
          await api<Breakdown>('POST', `/api/breakdowns/${saved.id}/revert`, {
            body: { version: saved.version, saveId, to },
          }),
        );
      } catch (error) {
        const uncertain = error instanceof ApiFailure && error.uncertain;
        const actuallySaved = uncertain ? null : explain(error, saveId);
        if (actuallySaved) finish(actuallySaved);
        // 退回可以重做一遍，结果一样，所以不用记着重发。
        if (uncertain) {
          update({
            trouble: { text: `不确定有没有退回，请再试一次：${error.message}`, retry: null },
          });
        }
      }
      update({ reverting: false });
    },
    [update, explain],
  );

  const undo = useCallback(async () => {
    await sending.current;
    const { timeline, position } = latest.current;
    const to = timeline[position - 1];
    if (to !== undefined) await revert(to, position - 1);
  }, [revert]);
  const redo = useCallback(async () => {
    await sending.current;
    const { timeline, position } = latest.current;
    const to = timeline[position + 1];
    if (to !== undefined) await revert(to, position + 1);
  }, [revert]);

  /** 等手上的几步都存好。没有存好时返回 null。 */
  const settle = useCallback(async (): Promise<Breakdown | null> => {
    await sending.current;
    const { queue, saved } = latest.current;
    return queue.length === 0 ? saved : null;
  }, []);
  const dismissTrouble = useCallback(() => update({ trouble: null }), [update]);

  return {
    ...state,
    source,
    readOnly: state.saved.confirmed !== null,
    canUndo: state.position > 0,
    canRedo: state.position < state.timeline.length - 1,
    run,
    retry,
    revert,
    undo,
    redo,
    settle,
    dismissTrouble,
  };
}
export type BreakdownEditor = ReturnType<typeof useBreakdown>;
