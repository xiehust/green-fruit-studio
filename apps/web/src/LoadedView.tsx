import { RotateCw } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import type { ApiFailure } from './api.ts';
import { useSession } from './session.tsx';
import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';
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

  if (state.status === 'loading') return <p className="loading">正在读取…</p>;
  if (state.status === 'failed') return <LoadFailure failure={state.failure} reload={reload} />;
  return children(state.data);
}

export function LoadFailure({
  failure,
  reload,
}: {
  failure: Pick<ApiFailure, 'message'>;
  reload: () => void;
}) {
  return (
    <div className="load-failure">
      <Notice tone="error">
        <p>读取失败：{failure.message}</p>
        <div className="actions">
          <Button unlocked size="small" icon={RotateCw} onClick={reload}>
            重试
          </Button>
        </div>
      </Notice>
    </div>
  );
}
