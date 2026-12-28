import { type ReactNode, useEffect } from 'react';
import { useSession } from './session.tsx';
import type { Loaded } from './useLoad.ts';

/** 只有读取成功才显示内容；失败时显示原因和重试，不显示可以保存的表单。 */
export function LoadedView<T>({
  state,
  reload,
  children,
}: {
  state: Loaded<T>;
  reload: () => void;
  children: (data: T) => ReactNode;
}) {
  const { expire } = useSession();
  const signedOut = state.status === 'failed' && state.failure.code === 'not_signed_in';
  useEffect(() => {
    if (signedOut) expire();
  }, [signedOut, expire]);

  if (state.status === 'loading') return <p className="muted">正在读取…</p>;
  if (state.status === 'failed') {
    return (
      <div className="notice error" role="alert">
        <p>读取失败：{state.failure.message}</p>
        <button type="button" onClick={reload}>
          重试
        </button>
      </div>
    );
  }
  return children(state.data);
}
