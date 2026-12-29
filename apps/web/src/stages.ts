import {
  type Activity,
  SHOT_STAGE_LABELS,
  type ShotProgress,
  type ShotStage,
  type Stall,
} from '@green-fruit/shared';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  Columns3,
  History,
  Hourglass,
  LoaderCircle,
  type LucideIcon,
  Mic,
  PencilLine,
  PowerOff,
  SearchX,
} from 'lucide-react';
import type { Tone } from './ui/Badge.tsx';

/** 镜头做到每一步时的图标和颜色。 */
export const STAGE_LOOKS: Record<ShotStage, { icon: LucideIcon; tone?: Tone }> = {
  incomplete: { icon: PencilLine },
  no_speech: { icon: Mic },
  not_generated: { icon: CircleDashed },
  to_select: { icon: Columns3, tone: 'warn' },
  selected: { icon: CircleCheck, tone: 'ok' },
  expired: { icon: History, tone: 'warn' },
};

/** 有任务在进行时怎么写。批量可能要等几天，停着的等不到，机器没开的不会动，都不能写成正在生成。 */
export const ACTIVITY_LABELS: Record<Activity, string> = {
  busy: '正在生成',
  waiting: '批量在等',
  paused: '停着',
  off: '机器没开',
  stalled: '查不到进展',
};
/** 自己部署的机器为什么没有进展，记录、候选和首页都用这个说法。 */
export const describeStall = (stall: Stall) => ACTIVITY_LABELS[stall === 'off' ? 'off' : 'stalled'];
export const ACTIVITY_ICONS: Record<Activity, LucideIcon> = {
  busy: LoaderCircle,
  waiting: Hourglass,
  paused: CirclePause,
  off: PowerOff,
  stalled: SearchX,
};

/** 一个镜头现在怎么样，只说最要紧的一件：先说要人处理的，再说正在做的，最后才是做到哪一步。 */
export function lookOfShot({
  stage,
  active,
  attentionJobId,
  failure,
  candidates,
}: Pick<ShotProgress, 'stage' | 'active' | 'attentionJobId' | 'failure' | 'candidates'>): {
  icon: LucideIcon;
  tone: Tone | undefined;
  text: string;
} {
  if (attentionJobId) {
    const text = '有任务等你处理';
    if (active !== 'paused') return { icon: CircleAlert, tone: 'warn', text };
    return {
      icon: ACTIVITY_ICONS.paused,
      tone: 'warn',
      text: `${ACTIVITY_LABELS.paused}，${text}`,
    };
  }
  if (active) {
    const icon = ACTIVITY_ICONS[active];
    const isIdle = active === 'off' || active === 'stalled';
    return { icon, tone: isIdle ? 'warn' : 'run', text: ACTIVITY_LABELS[active] };
  }
  if (failure?.stopped) return { icon: CircleAlert, tone: 'warn', text: '上次没有等到结果' };
  if (failure) return { icon: CircleAlert, tone: 'bad', text: '上次没有生成成功' };
  const { icon, tone } = STAGE_LOOKS[stage];
  const text = stage === 'to_select' ? `${candidates} 个候选，待选用` : SHOT_STAGE_LABELS[stage];
  return { icon, tone, text };
}
