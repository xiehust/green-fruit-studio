import { ASPECT_RATIO_LABELS, STYLE_TYPE_LABELS, type Work } from '@green-fruit/shared';
import { Link } from 'react-router';
import { formatBudget } from '../budget.ts';
import { LoadedView } from '../LoadedView.tsx';
import { useLoad } from '../useLoad.ts';

export function WorksPage() {
  const { state, reload } = useLoad<Work[]>('/api/works');
  return (
    <>
      <div className="title-row">
        <h1>作品</h1>
        <Link to="/works/new" className="button primary">
          新建作品
        </Link>
      </div>
      <LoadedView state={state} reload={reload}>
        {(works) =>
          works.length === 0 ? (
            <p className="empty">还没有作品，先新建一部。</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>名称</th>
                  <th>画幅</th>
                  <th>画风类型</th>
                  <th>预算上限</th>
                  <th>最近修改</th>
                </tr>
              </thead>
              <tbody>
                {works.map((work) => (
                  <tr key={work.id}>
                    <td>
                      <Link to={`/works/${work.id}`}>{work.name}</Link>
                    </td>
                    <td>{ASPECT_RATIO_LABELS[work.aspectRatio]}</td>
                    <td>{STYLE_TYPE_LABELS[work.styleType]}</td>
                    <td>{formatBudget(work.budgetLimitCents)}</td>
                    <td>{new Date(work.updatedAt).toLocaleString('zh-CN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </LoadedView>
    </>
  );
}
