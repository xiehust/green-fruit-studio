import {
  type ArchivedWork,
  type ArchivedWorks,
  ASPECT_RATIO_LABELS,
  describeUnsettled,
  isLongArchived,
  thumbnailUrl,
} from '@green-fruit/shared';
import { Archive, Clapperboard, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { describeBack, restoreWorks } from '../archive/actions.ts';
import { DeleteDialog } from '../archive/DeleteDialog.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { describeBoth, describeBriefly } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useSession } from '../session.tsx';
import { Page } from '../shell/Page.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';

const URL = '/api/works/archived';

/** 归档了的全部作品：打开看，取回来，或者删掉。下面是已经删掉的花了多少。 */
export function ArchivedPage() {
  const { state, reload } = useLoad<ArchivedWorks>(URL);
  return (
    <Page title="已归档" back={<Link to="/works">全部作品</Link>}>
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Content loaded={loaded} />}
      </LoadedView>
    </Page>
  );
}

function Content({ loaded }: { loaded: ArchivedWorks }) {
  const { latest, read, refresh, problem: stale } = useLatest(loaded, URL);
  useKeepFresh(read, changesOf('works', 'jobs', 'exports', 'agent'), { loaded });
  const { run, busy, problem } = useAction();
  const [deleting, setDeleting] = useState<ArchivedWork | null>(null);
  const canDelete = useSession().user.role === 'admin';
  const { works, deleted } = latest;
  const restore = ({ id }: ArchivedWork) =>
    run('取回来', async () => {
      notify(describeBack(await restoreWorks([id])));
      await refresh();
    });
  return (
    <>
      <RefreshProblem problem={stale} refresh={refresh} />
      <Problem text={problem} />
      {works.length === 0 ? (
        <EmptyState icon={Archive}>
          没有归档的作品。不做了的作品，在“全部作品”里归档之后，都在这里。
        </EmptyState>
      ) : (
        <>
          <p className="muted">归档的只能看，不能改，也不能生成。取回来就能接着做，内容都还在。</p>
          <ul className="archived-works" aria-label="已归档的作品">
            {works.map((work) => (
              <Row
                key={work.id}
                work={work}
                busy={busy}
                onRestore={() => void restore(work)}
                onDelete={canDelete ? () => setDeleting(work) : null}
              />
            ))}
          </ul>
        </>
      )}
      {deleted.length > 0 && (
        <section className="group" aria-label="已删除的作品">
          <h2>已删除的作品</h2>
          <p className="muted">内容和文件都没有了，花过的钱还算在每个月的花费里。</p>
          <table className="table">
            <thead>
              <tr>
                <th>作品</th>
                <th>花了多少</th>
                <th>什么时候删的</th>
              </tr>
            </thead>
            <tbody>
              {deleted.map((work) => (
                <tr key={work.id}>
                  <td className="cut-name">{work.name}</td>
                  <td>{describeBoth(work.spending)}</td>
                  <td>{new Date(work.deletedAt).toLocaleString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <DeleteDialog work={deleting} onClose={() => setDeleting(null)} onDeleted={refresh} />
    </>
  );
}

function Row({
  work: { id, name, coverId, aspectRatio, episodes, shots, spending, archived },
  busy,
  onRestore,
  onDelete,
}: {
  work: ArchivedWork;
  busy: boolean;
  onRestore: () => void;
  /** 没有权限删的为 null。 */
  onDelete: (() => void) | null;
}) {
  const now = useNow();
  const left = describeUnsettled(archived.unsettled, { isOld: isLongArchived(archived.at, now) });
  const facts = [
    ASPECT_RATIO_LABELS[aspectRatio],
    episodes > 0 ? `${episodes} 集，${shots} 个镜头` : '还没有集',
    describeBriefly(spending),
  ];
  return (
    <li className="archived-work">
      <div className={classes('archived-cover', !coverId && 'blank')}>
        {coverId ? (
          <img src={thumbnailUrl(coverId, 320)} alt="" loading="lazy" />
        ) : (
          <Clapperboard size={22} strokeWidth={1.4} aria-hidden />
        )}
      </div>
      <div className="archived-text">
        <Link to={`/works/${id}/episodes`} className="strong-link">
          {name}
        </Link>
        <span className="muted">{facts.filter(Boolean).join(' · ')}</span>
        <span className="muted">{ago(archived.at, now)}归档</span>
        {left.length > 0 && <span className="tone-warn">{left.join('；')}</span>}
      </div>
      <div className="actions">
        <Button
          size="small"
          icon={Undo2}
          disabled={busy}
          aria-label={`取回来：${name}`}
          onClick={onRestore}
        >
          取回来
        </Button>
        {onDelete && (
          <Button
            size="small"
            variant="quiet"
            icon={Trash2}
            disabled={busy}
            aria-label={`删除：${name}`}
            onClick={onDelete}
          >
            删除
          </Button>
        )}
      </div>
    </li>
  );
}
