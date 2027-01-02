import {
  type FinalPlan,
  type FinalSettings,
  gapsOf,
  playSounds,
  type ShotCut,
  type TimelineShot,
} from '@green-fruit/shared';
import { AudioLines, CircleCheck, TriangleAlert, Volume2 } from 'lucide-react';
import { useRef } from 'react';
import { Link } from 'react-router';
import { shotPagePath } from '../links.ts';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';

/** 列出几个镜头，更多的只写个数。 */
const SHOWN = 12;

/** 预览上面的几行：一集还差什么，点编号就去那个镜头。都好了也写明。没有放声音的，在这里一下都放出来。 */
export function Gaps({
  shots,
  settings,
  plan,
  onChange,
  onFill,
  onOpen,
}: {
  shots: readonly TimelineShot[];
  settings: FinalSettings;
  plan: FinalPlan;
  onChange: (cuts: ShotCut[]) => void;
  /** 去“声音”里补现场声、重说台词。 */
  onFill: () => void;
  /** 在这一页打开一个镜头，听它的声音。 */
  onOpen: (shotId: string) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const gaps = gapsOf(shots, settings, plan);
  if (gaps.every(({ isMinor }) => isMinor)) {
    gaps.unshift({
      text: '每个镜头都选好了',
      shots: [],
      isMinor: true,
      canPlay: false,
      fill: '',
      opensShot: false,
    });
  }
  return (
    <ul ref={list} tabIndex={-1} className="final-gaps" aria-label="还差什么">
      {gaps.map(({ text, shots: own, isMinor, canPlay, fill, opensShot }) => {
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
                  {opensShot ? (
                    <button type="button" className="link" onClick={() => onOpen(shotId)}>
                      {number}
                    </button>
                  ) : (
                    <Link to={shotPagePath(shotId)}>{number}</Link>
                  )}
                </span>
              ))}
              {own.length > SHOWN && ' 等'}
            </span>
            {fill && (
              <Button size="small" icon={AudioLines} unlocked onClick={onFill}>
                {fill}
              </Button>
            )}
            {canPlay && (
              <Button
                size="small"
                icon={Volume2}
                onClick={() => {
                  onChange(playSounds(settings.shots, own));
                  // 这个按钮马上就没有了。
                  list.current?.focus();
                }}
              >
                {own.length > 1 ? '都放出来' : '放出来'}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
