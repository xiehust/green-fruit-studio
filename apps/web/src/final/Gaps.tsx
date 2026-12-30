import { type FinalSettings, gapsOf, type TimelineShot } from '@green-fruit/shared';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { shotPagePath } from '../links.ts';
import { classes } from '../ui/classes.ts';

/** 列出几个镜头，更多的只写个数。 */
const SHOWN = 12;

/** 预览上面的几行：一集还差什么，点编号就去那个镜头。都好了也写明。 */
export function Gaps({
  shots,
  settings,
}: {
  shots: readonly TimelineShot[];
  settings: FinalSettings;
}) {
  const gaps = gapsOf(shots, settings);
  if (gaps.every(({ isMinor }) => isMinor)) {
    gaps.unshift({ text: '每个镜头都选好了', shots: [], isMinor: true });
  }
  return (
    <ul className="final-gaps" aria-label="还差什么">
      {gaps.map(({ text, shots: own, isMinor }) => {
        const Icon = isMinor ? CircleCheck : TriangleAlert;
        return (
          <li key={text} className={classes(!isMinor && 'warn')}>
            <Icon size={14} aria-hidden />
            <span>
              {text}
              {own.length > 0 && '：镜头 '}
              {own.slice(0, SHOWN).map(({ shotId, number }, index) => (
                <span key={shotId}>
                  {index > 0 && '、'}
                  <Link to={shotPagePath(shotId)}>{number}</Link>
                </span>
              ))}
              {own.length > SHOWN && ' 等'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
