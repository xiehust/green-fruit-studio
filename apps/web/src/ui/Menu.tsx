import { Menu as Base } from '@base-ui/react/menu';
import type { LucideIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';
import { classes } from './classes.ts';
import { type Unlockable, useLocked } from './locked.ts';

/** 点一个按钮弹出的菜单。 */
export function Menu({
  trigger,
  side = 'bottom',
  align = 'start',
  onOpen,
  children,
}: {
  /** 打开菜单的按钮。 */
  trigger: ReactElement;
  side?: 'bottom' | 'right';
  align?: 'start' | 'end';
  /** 打开时要做的，例如重新读取里面的内容。 */
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <Base.Root onOpenChange={(open) => open && onOpen?.()}>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner className="layer" side={side} align={align} sideOffset={6}>
          <Base.Popup className="popup menu">{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

interface ItemProps {
  icon?: LucideIcon;
  /** 右边的补充说明。 */
  note?: ReactNode;
  children: ReactNode;
}

const itemContent = ({ icon: Icon, note, children }: ItemProps) => (
  <>
    {Icon && <Icon size={15} aria-hidden />}
    <span className="menu-text">{children}</span>
    {note && <span className="menu-note">{note}</span>}
  </>
);

export function MenuItem({
  onSelect,
  danger = false,
  unlocked,
  ...content
}: ItemProps & Unlockable & { onSelect: () => void; danger?: boolean }) {
  const isLocked = useLocked(unlocked);
  return (
    <Base.Item
      className={classes('menu-item', danger && 'danger')}
      disabled={isLocked}
      onClick={onSelect}
    >
      {itemContent(content)}
    </Base.Item>
  );
}

export function MenuLink({
  to,
  current = false,
  state,
  ...content
}: ItemProps & {
  to: string;
  /** 就是现在所在的地方。 */
  current?: boolean;
  /** 带给那一页的，见 react-router。 */
  state?: unknown;
}) {
  return (
    <Base.LinkItem
      closeOnClick
      className={classes('menu-item', current && 'current')}
      render={<Link to={to} state={state} aria-current={current ? 'true' : undefined} />}
    >
      {itemContent(content)}
    </Base.LinkItem>
  );
}

/** 放在最后的几项，前面再多也一直看得到。 */
export const MenuFooter = ({ children }: { children: ReactNode }) => (
  <div className="menu-footer">{children}</div>
);

/** 菜单里不能点的一段说明。 */
export const MenuHeading = ({ children }: { children: ReactNode }) => (
  <div className="menu-heading">{children}</div>
);
