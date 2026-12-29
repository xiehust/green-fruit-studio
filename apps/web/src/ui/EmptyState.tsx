import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** 还没有内容时显示的说明，以及从哪里开始。读取失败时不能用它。 */
export function EmptyState({
  icon: Icon,
  children,
  action,
}: {
  icon: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <Icon size={22} strokeWidth={1.6} aria-hidden />
      <p>{children}</p>
      {action}
    </div>
  );
}
