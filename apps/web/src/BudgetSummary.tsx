import { type Budget, spentCents } from '@green-fruit/shared';
import { Link } from 'react-router';
import { formatYuan, SIMULATED_NOTE } from './money.ts';
import { Notice } from './ui/Notice.tsx';
import { Meter } from './ui/Progress.tsx';

/** 没有预算就不能生成。在作品、集和镜头里都提醒，不要做到最后才发现。 */
export function BudgetMissing({ workId }: { workId: string }) {
  return (
    <Notice tone="warning">
      <p>
        这部作品还没有设置预算上限，不能生成。<Link to={`/works/${workId}`}>去作品设置里填写</Link>
      </p>
    </Notice>
  );
}

/** 预算用了多少、还剩多少。模拟和真实分开显示，互不占用。 */
export function BudgetSummary({ budget, workId }: { budget: Budget; workId: string }) {
  const { limitCents, spending } = budget;
  if (limitCents === null) return <BudgetMissing workId={workId} />;
  const { simulated, real } = spending;
  const rows = [
    { label: `花费（${SIMULATED_NOTE}）`, spent: simulated },
    // 还没有接真实的模型，花过才显示。
    ...(spentCents(real) > 0 ? [{ label: '真实花费', spent: real }] : []),
  ];
  return (
    <div className="budget">
      {rows.map(({ label, spent }) => {
        const used = spentCents(spent);
        const left = formatYuan(Math.max(0, limitCents - used));
        return (
          <div key={label} className="budget-row">
            <p>
              {label}：已花 {formatYuan(spent.settledCents)}，占用 {formatYuan(spent.reservedCents)}
              ，上限 {formatYuan(limitCents)}，还能用 <strong>{left}</strong>
            </p>
            <Meter
              label={label}
              value={used}
              max={limitCents}
              valueText={`${formatYuan(used)}，上限 ${formatYuan(limitCents)}`}
              full={used >= limitCents}
            />
          </div>
        );
      })}
    </div>
  );
}
