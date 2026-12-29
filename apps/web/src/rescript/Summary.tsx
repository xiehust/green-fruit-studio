import type { RescriptSummary } from '@green-fruit/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Notice } from '../ui/Notice.tsx';
import { describeShotEdits, describeSummary } from './words.ts';

/** 改了哪些，几个结果会过期。确认前和记录里都用它。linked 时镜头能点开。children 放在改动的前面，改动可能有很多行。 */
export function Summary({
  summary,
  linked = false,
  children,
}: {
  summary: RescriptSummary;
  linked?: boolean;
  children?: ReactNode;
}) {
  const { title, scenes, shots, turnsReal = [] } = summary;
  const isEmpty = !title && scenes.length === 0 && shots.length === 0;
  return (
    <div className="rescript-summary">
      {turnsReal.length > 0 && (
        <Notice tone="warning" label="会变成真的花钱">
          {turnsReal.map((text) => (
            <p key={text}>
              <strong>{text}</strong>
            </p>
          ))}
        </Notice>
      )}
      <ul aria-label="影响">
        {describeSummary(summary).map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {children}
      {isEmpty ? (
        <p>没有镜头要改，只是把这一集对应的剧本换成新的。</p>
      ) : (
        <ul className="rescript-shots" aria-label="改动">
          {title && (
            <li>
              集名：{title.before || '没有标题'} → {title.after || '没有标题'}
            </li>
          )}
          {scenes.map(({ label, what }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 只显示，不会变
            <li key={index}>
              {label}：{what.join('、')}
            </li>
          ))}
          {shots.map((shot) => (
            <li key={shot.number}>
              {linked && shot.shotId ? (
                <Link to={`/shots/${shot.shotId}`}>{describeShotEdits(shot)}</Link>
              ) : (
                describeShotEdits(shot)
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
