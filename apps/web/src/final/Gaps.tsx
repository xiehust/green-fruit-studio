import {
  type ShotCut,
  type TimelineShot,
  type TimelineVoice,
  unusedCutOf,
} from '@green-fruit/shared';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { shotPagePath } from '../links.ts';
import { classes } from '../ui/classes.ts';

const videoOf = ({ picture }: TimelineShot) => (picture.kind === 'video' ? picture : null);

/** 放的是配音，和视频里的嘴不一定对得上。 */
const MISMATCHED: readonly TimelineVoice[] = [
  'unmatched',
  'partial',
  'unknown',
  'changed',
  'recut',
];

/** 还差什么。isMinor 的不影响，只是告诉主人。 */
const KINDS: readonly {
  test: (shot: TimelineShot, cuts: readonly ShotCut[]) => boolean;
  text: (count: number) => string;
  isMinor?: true;
}[] = [
  {
    test: (shot) => videoOf(shot) === null,
    text: (count) => `${count} 个镜头还没有视频，先用地点图代替`,
  },
  {
    test: (shot) => videoOf(shot)?.selected === false,
    text: (count) => `${count} 个镜头还没有选用，先用最新的候选`,
  },
  {
    test: (shot) => videoOf(shot)?.expired === true,
    text: (count) => `${count} 个镜头的视频可能过期`,
  },
  {
    test: ({ lines }) => lines.some(({ speech }) => speech === null),
    text: (count) => `${count} 个镜头有台词还没有配音，没有声音`,
  },
  {
    test: ({ voice }) => MISMATCHED.includes(voice),
    text: (count) => `${count} 个镜头的口型可能对不上`,
  },
  {
    test: (shot, cuts) => unusedCutOf(cuts, shot) !== undefined,
    text: (count) => `${count} 个镜头换了候选，原来裁的没有用上`,
    isMinor: true,
  },
  {
    test: (shot) => videoOf(shot)?.simulated === true,
    text: (count) => `${count} 个镜头是模拟的画面，角上带着标记`,
    isMinor: true,
  },
];
/** 列出几个镜头，更多的只写个数。 */
const SHOWN = 12;

/** 一集还差什么。没有的不列。 */
export const gapsOf = (shots: readonly TimelineShot[], cuts: readonly ShotCut[]) =>
  KINDS.flatMap(({ test, text, isMinor }) => {
    const own = shots.filter((shot) => test(shot, cuts));
    return own.length > 0 ? [{ text: text(own.length), shots: own, isMinor }] : [];
  });

/** 预览上面的几行：一集还差什么，点编号就去那个镜头。都好了也写明。 */
export function Gaps({
  shots,
  cuts,
}: {
  shots: readonly TimelineShot[];
  cuts: readonly ShotCut[];
}) {
  const gaps = gapsOf(shots, cuts);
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
