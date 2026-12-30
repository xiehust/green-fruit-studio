import { type Archived, describeUnsettled, isLongArchived } from '@green-fruit/shared';
import { Archive, Undo2 } from 'lucide-react';
import { Link } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { describeBack, restoreWorks } from './actions.ts';

/** 归档了的作品，每一页上面都写着：只能看，还有什么没完，和取回来。 */
export function ArchivedBar({
  workId,
  archived: { at, unsettled },
}: {
  workId: string;
  archived: Archived;
}) {
  const { run, busy, problem } = useAction();
  const now = useNow();
  const left = describeUnsettled(unsettled, { isOld: isLongArchived(at, now) });
  const hasJobs = unsettled.sent + unsettled.unsent + unsettled.waiting > 0;
  const restore = () =>
    run('取回来', async () => {
      notify(describeBack(await restoreWorks([workId])));
    });
  return (
    <section className="archived-bar" aria-label="已归档">
      <Archive size={16} aria-hidden />
      <div className="archived-text">
        <p>
          <strong>已归档</strong>
          <span className="muted">{ago(at, now)}</span>
          只能看，不能改，也不能生成。
        </p>
        {left.length > 0 && (
          <p className="muted">
            {left.join('；')}。{hasJobs && <Link to={`/works/${workId}/jobs`}>看生成记录</Link>}
          </p>
        )}
        <Problem text={problem} />
      </div>
      <Button size="small" icon={Undo2} disabled={busy} onClick={() => void restore()}>
        取回来
      </Button>
    </section>
  );
}
