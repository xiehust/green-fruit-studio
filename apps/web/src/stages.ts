import type { ShotStage } from '@green-fruit/shared';
import {
  CircleCheck,
  CircleDashed,
  Columns3,
  History,
  type LucideIcon,
  Mic,
  PencilLine,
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
