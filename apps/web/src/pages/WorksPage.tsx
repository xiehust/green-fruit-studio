import {
  ASPECT_RATIO_LABELS,
  mediaUrl,
  STYLE_TYPE_LABELS,
  type WorkListItem,
} from '@green-fruit/shared';
import { Film, Plus, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { formatBudget } from '../budget.ts';
import { LoadedView } from '../LoadedView.tsx';
import { ImportDialog } from '../script/ImportDialog.tsx';
import { Page } from '../shell/Page.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useLoad } from '../useLoad.ts';

export function WorksPage() {
  const { state, reload } = useLoad<WorkListItem[]>('/api/works');
  const [importing, setImporting] = useState(false);
  return (
    <Page
      title="作品"
      actions={
        <>
          <ButtonLink to="/works/new" icon={Plus}>
            新建作品
          </ButtonLink>
          <Button variant="primary" icon={Upload} onClick={() => setImporting(true)}>
            导入剧本
          </Button>
        </>
      }
    >
      <LoadedView state={state} reload={reload}>
        {(works) =>
          works.length === 0 ? (
            <EmptyState icon={Film}>还没有作品。导入写好的剧本，或者先新建一部。</EmptyState>
          ) : (
            <ul className="works">
              {works.map((work) => (
                <WorkCard key={work.id} work={work} />
              ))}
            </ul>
          )
        }
      </LoadedView>
      <ImportDialog
        open={importing}
        onClose={() => {
          setImporting(false);
          reload();
        }}
      />
    </Page>
  );
}

function WorkCard({ work }: { work: WorkListItem }) {
  return (
    <li className="work">
      <div className={work.coverId ? 'work-cover' : 'work-cover blank'}>
        {work.coverId && <img src={mediaUrl(work.coverId)} alt="" loading="lazy" />}
        <div className="work-tags">
          <span>{ASPECT_RATIO_LABELS[work.aspectRatio]}</span>
          <span>{STYLE_TYPE_LABELS[work.styleType]}</span>
        </div>
        <Link to={`/works/${work.id}`} className="work-name">
          {work.name}
        </Link>
      </div>
      <div className="work-facts">
        <span>预算上限 {formatBudget(work.budgetLimitCents)}</span>
        <span className="muted">{new Date(work.updatedAt).toLocaleString('zh-CN')} 修改</span>
      </div>
    </li>
  );
}
