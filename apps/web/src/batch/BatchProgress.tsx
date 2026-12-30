import type { BatchCancellation, BatchProgress } from '@green-fruit/shared';
import { CircleX } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { heldPath } from '../links.ts';
import { formatPrice } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { useAction } from '../useAction.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { describeProgress } from './words.ts';

/** 刚提交的一批做到哪里了。关掉也会接着做。 */
export function SubmittedBatch({
  requestId,
  onChanged,
}: {
  requestId: string;
  onChanged: () => void;
}) {
  const url = `/api/batches/${requestId}`;
  const { state, reload } = useLoad<BatchProgress>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Submitted loaded={loaded} url={url} onChanged={onChanged} />}
    </LoadedView>
  );
}

function Submitted({
  loaded,
  url,
  onChanged,
}: {
  loaded: BatchProgress;
  url: string;
  onChanged: () => void;
}) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { jobs, queued, submitted, succeeded, attention, workId } = latest;
  usePolling(queued + submitted > 0 ? 'busy' : null, refresh);
  useKeepFresh(read, changesInWork(workId, 'jobs'), { loaded });
  return (
    <div className="stack">
      <RefreshProblem problem={problem} refresh={refresh} />
      <p role="status">
        <strong>
          {jobs} 个任务，{describeProgress(latest)}。
        </strong>
        {queued + submitted > 0 && '在后台接着做，可以关掉这里。'}
      </p>
      {attention > 0 && (
        <p>
          <Link to={`/works/${workId}/jobs`}>去处理等你处理的 {attention} 个</Link>
        </p>
      )}
      <ProgressBar label="做好了几个" value={Math.round((succeeded / jobs) * 100)} />
      <CancelBatch
        batch={latest}
        onChanged={async () => {
          await refresh();
          onChanged();
        }}
      />
    </div>
  );
}

/** 取消还在排队的，写明取消了几个、几个已经提交不能取消。 */
export function CancelBatch({
  batch,
  onChanged,
}: {
  batch: BatchProgress;
  onChanged: () => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  const [done, setDone] = useState<BatchCancellation | null>(null);
  const { requestId, workId, queued, problem: stuck, simulated, free } = batch;
  const cancel = () =>
    run('取消', async () => {
      try {
        setDone(await api('POST', `/api/batches/${requestId}/cancel`));
      } finally {
        await onChanged();
      }
    });
  return (
    <>
      {queued > 0 && stuck && (
        <Notice tone="warning">
          <p>{stuck}</p>
          {/* 只有真实的会因为余额不足停下，模拟的没有要确认的。 */}
          {!simulated && !free && (
            <p>
              <Link to={heldPath(workId)}>看停下的几个</Link>
            </p>
          )}
        </Notice>
      )}
      <Problem text={problem} />
      {done && (
        <p role="status">
          取消了 {done.cancelled} 个{free ? '' : '，预算已经释放'}。
          {done.submitting > 0 &&
            `有 ${done.submitting} 个正好在提交，没有交成的话也会取消；已经交成的不能取消，会照常生成；弄不清的会请你决定。`}
          {done.submitted > 0 && `另外 ${done.submitted} 个已经提交，不能在这里取消。`}
          {!free && `现在占用和花掉的是 ${formatPrice(done.progress.costCents, simulated)}。`}
        </p>
      )}
      {queued > 0 && (
        <div className="actions">
          <Button
            unlocked
            size="small"
            icon={CircleX}
            disabled={busy}
            onClick={() => void cancel()}
          >
            取消还在排队的 {queued} 个
          </Button>
        </div>
      )}
    </>
  );
}
