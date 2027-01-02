import { MACHINE_WAIT_MINUTES, type MachineStatus as Status } from '@green-fruit/shared';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Notice } from '../ui/Notice.tsx';

/** 开机要十几分钟，隔这么久看一次就够。 */
const INTERVAL_MS = 15_000;

/**
 * 自己部署的机器现在开着没有。它平时是关着的，用的时候才开，所以提交之前就说清楚，不等交了才发现。只是提醒，
 * 不拦：先交了排着，开好会自动接着交。地址或密钥不对的，等也没有用，写法不同。没有问到就不说，免得说错。
 */
export function MachineStatus({
  model,
  howTo,
}: {
  model: string;
  /** 怎样开机，只在没有开的时候写。 */
  howTo?: ReactNode;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const read = useCallback(
    async (signal: AbortSignal) => {
      const query = new URLSearchParams({ model });
      const latest = await api<Status>('GET', `/api/video-models/self-hosted/status?${query}`, {
        signal,
      }).catch(() => null);
      if (!signal.aborted) setStatus(latest);
    },
    [model],
  );
  useEffect(() => {
    // 换了模型，上一台机器的情况就不算了。
    setStatus(null);
    const controller = new AbortController();
    void read(controller.signal);
    const timer = setInterval(() => {
      if (!document.hidden) void read(controller.signal);
    }, INTERVAL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [read]);
  return (
    <div role="status">
      {status?.problem && (
        <Notice tone="warning">
          <p>
            <strong>{status.problem}。</strong>
            {status.waits
              ? `现在提交会先在这里排着，${MACHINE_WAIT_MINUTES.start} 分钟之内开好就自动接着交；到时还没有开，就不会生成。`
              : '改好之前，提交了也会马上失败，不会生成。'}
          </p>
          {status.waits && howTo && <p>{howTo}</p>}
        </Notice>
      )}
    </div>
  );
}
