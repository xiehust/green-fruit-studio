import type { AgentCancellation, AgentUnfinished, JobCount } from '@green-fruit/shared';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { describeCancellation } from '../generate/held-words.ts';
import { formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useAction } from '../useAction.ts';
import { changesOf } from '../useKeepFresh.ts';

export const unfinishedUrl = (workId?: string) =>
  `/api/agent/unfinished${workId ? `?workId=${encodeURIComponent(workId)}` : ''}`;
const AFFECTS = changesOf('jobs', 'agent');

/** 例如“一共 5.00 元”。自己部署的不收钱。 */
export const describeCount = ({ jobs, free, cents }: JobCount): string =>
  free === jobs
    ? '都用你自己的机器，不另外收费'
    : `一共 ${formatYuan(cents)}${free > 0 ? `，其中 ${free} 个用你自己的机器，不收钱` : ''}`;

/**
 * agent 提的、还没有做完的真实任务。让它停下、收回额度只管以后的，已经提交的照常交、照常扣费，所以在旁边写明还有
 * 几个，不要的由主人一起取消。都有结果了就不显示。
 */
export function UnfinishedJobs({
  work,
}: {
  /** 只看这部作品的。不写就是全部作品的。 */
  work?: { id: string; name: string };
}) {
  const url = unfinishedUrl(work?.id);
  const { data, failed, retry } = useBackground<AgentUnfinished>(url, AFFECTS);
  const { run, busy, problem } = useAction();
  const [done, setDone] = useState<AgentCancellation | null>(null);
  const cancel = () =>
    void run('取消', async () => {
      setDone(null);
      const body = work ? { workId: work.id } : {};
      setDone(await api<AgentCancellation>('POST', '/api/agent/unfinished/cancel', { body }));
    });
  if (!data) return failed ? <NotLoaded what="还有几个任务没有做完" onRetry={retry} /> : null;
  const { unsent, sent } = data;
  const isNothing = unsent.jobs + sent.jobs === 0;
  if (isNothing && !done && !problem) return null;
  return (
    <Notice tone="warning" label={`${work ? `《${work.name}》` : ''}还会照常做完的任务`}>
      {done &&
        describeCancellation(done, '在“生成记录”的“等你处理”里').map((line) => (
          <p key={line} role="status">
            {line}
          </p>
        ))}
      {unsent.jobs > 0 && (
        <>
          <p>
            {work && `《${work.name}》里`}还有 <strong>{unsent.jobs} 个</strong>
            真实任务已经提交、还没交给供应商，{describeCount(unsent)}。
            <strong>会照常交{unsent.free < unsent.jobs && '、照常扣费'}。</strong>
          </p>
          <Button size="small" icon={X} disabled={busy} onClick={cancel}>
            把还没交出去的 {unsent.jobs} 个也取消
          </Button>
        </>
      )}
      {sent.jobs > 0 && (
        <p>
          {unsent.jobs > 0 ? '另外' : `${work ? `《${work.name}》里` : ''}还`}有 {sent.jobs}{' '}
          个已经交给供应商，会做完，{describeCount(sent)}。
        </p>
      )}
      {work && !isNothing && <Link to={`/works/${work.id}/jobs`}>看生成记录</Link>}
      <Problem text={problem} />
    </Notice>
  );
}
