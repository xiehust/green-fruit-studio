import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { classes } from './classes.ts';

/** 完成、进行中、要人处理、出错；不写就是中性的。颜色之外，文字也要说清楚状态。 */
export type Tone = 'ok' | 'run' | 'warn' | 'bad';

/** 小标签，用来写状态。 */
export function Badge({
  tone,
  icon: Icon,
  children,
}: {
  tone?: Tone | undefined;
  icon?: LucideIcon | undefined;
  children: ReactNode;
}) {
  return (
    <span className={classes('badge', tone)}>
      {Icon && <Icon size={12} strokeWidth={2.4} aria-hidden />}
      {children}
    </span>
  );
}
