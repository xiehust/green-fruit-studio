import { CircleAlert, CircleCheck, Info, type LucideIcon, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { classes } from './classes.ts';

export type NoticeTone = 'error' | 'warning' | 'success' | 'info';

const ICONS: Record<NoticeTone, LucideIcon> = {
  error: CircleAlert,
  warning: TriangleAlert,
  success: CircleCheck,
  info: Info,
};

/**
 * 页面里的一条提示。error 会马上念给读屏软件；平时就在那里的提醒不会打断人，
 * 突然出现、必须马上知道的写 role="alert"。
 */
export function Notice({
  tone,
  role = tone === 'error' ? 'alert' : undefined,
  label,
  children,
}: {
  tone: NoticeTone;
  role?: 'alert' | 'status' | undefined;
  /** 内容多、有按钮的提示，写明它是什么。 */
  label?: string;
  children: ReactNode;
}) {
  const Icon = ICONS[tone];
  const content = (
    <>
      <Icon size={16} aria-hidden />
      <div className="notice-body">{children}</div>
    </>
  );
  return label ? (
    <section className={classes('notice', tone)} aria-label={label}>
      {content}
    </section>
  ) : (
    <div className={classes('notice', tone)} role={role}>
      {content}
    </div>
  );
}
