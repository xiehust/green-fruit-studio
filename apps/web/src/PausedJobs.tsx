import type { Job } from '@green-fruit/shared';
import { Link } from 'react-router';
import { JumpButton } from './JumpButton.tsx';
import { heldPath } from './links.ts';

/** 这个镜头停着的视频：为什么等不到，去哪里处理。还没交出去的和供应商暂停的，做法不一样。 */
export function PausedJobs({ jobs }: { jobs: readonly Job[] }) {
  const held = jobs.filter(({ status }) => status === 'queued');
  const [first] = held;
  const [vendor, ...others] = jobs.filter(({ status }) => status !== 'queued');
  return (
    <>
      {first && (
        <p>
          <strong>有 {held.length} 个视频停着，还没有交给供应商，等是等不到的。</strong>
          要先充值，变了的还要确认；不想要了就取消。{' '}
          <Link to={heldPath(first.workId)}>去处理停下的视频</Link>
        </p>
      )}
      {vendor && (
        <p>
          <strong>有 {others.length + 1} 个视频已经交给供应商，被它暂停着。</strong>
          {vendor.resumesOnTopUp ? '充值后' : '恢复之后'}
          它会接着做并扣费，改过内容也一样，我们拦不住。{' '}
          <JumpButton to={`job-${vendor.id}`}>去看原因</JumpButton>
        </p>
      )}
    </>
  );
}
