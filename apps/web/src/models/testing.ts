import { useSyncExternalStore } from 'react';
import { ApiFailure, api } from '../api.ts';

interface Testing {
  /** 正在测试哪个模型。同时只测一个，换到别的页面再回来也还在。 */
  modelId: string | null;
  /** 已经有了结果，等页面读到最新内容。 */
  finished: boolean;
  /** 打开这一页之后最近测试过的，结果一直显示着。 */
  recentId: string | null;
  /** 最近一次没有得到结果的原因。 */
  failure: { modelId: string; text: string } | null;
}

let current: Testing = { modelId: null, recentId: null, finished: false, failure: null };
const listeners = new Set<() => void>();
function update(next: Partial<Testing>) {
  current = { ...current, ...next };
  for (const listener of listeners) listener();
}

export const useTesting = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );

/** 测试会花钱，所以前一次没有结束时不会再发。结果由接口服务保存，页面读最新内容就能看到。 */
export async function startTest(modelId: string) {
  if (current.modelId) return;
  update({ modelId, recentId: modelId, finished: false, failure: null });
  try {
    await api('POST', `/api/text-models/${modelId}/test`);
  } catch (error) {
    if (!(error instanceof ApiFailure)) throw error;
    const text = error.uncertain
      ? `没有收到测试结果：${error.message}。这次可能已经花了一点钱，结果也可能已经记在下面，请先看看，没有的话再测一次。`
      : `没有完成测试：${error.message}`;
    update({ failure: { modelId, text } });
  } finally {
    update({ finished: true });
  }
}

/** 页面已经读到最新内容。 */
export const settleTest = () => update({ modelId: null, finished: false });
