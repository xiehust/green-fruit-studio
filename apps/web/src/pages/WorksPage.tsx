import {
  ASPECT_RATIO_LABELS,
  mediaUrl,
  STYLE_TYPE_LABELS,
  type WorkListItem,
} from '@green-fruit/shared';
import { Film, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { formatBudget } from '../budget.ts';
import { LoadedView } from '../LoadedView.tsx';
import { Page } from '../shell/Page.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useLoad } from '../useLoad.ts';

export function WorksPage() {
  const { state, reload } = useLoad<WorkListItem[]>('/api/works');
  return (
    <Page
      title="作品"
      actions={
        <ButtonLink to="/works/new" variant="primary" icon={Plus}>
          新建作品
        </ButtonLink>
      }
    >
      <LoadedView state={state} reload={reload}>
        {(works) =>
          works.length === 0 ? (
            <EmptyState icon={Film}>还没有作品，先新建一部。</EmptyState>
          ) : (
            <ul className="works">
              {works.map((work) => (
                <WorkCard key={work.id} work={work} />
              ))}
            </ul>
          )
        }
      </LoadedView>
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
