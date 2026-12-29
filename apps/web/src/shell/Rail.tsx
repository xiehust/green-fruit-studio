import { type CurrentUser, ROLE_LABELS } from '@green-fruit/shared';
import { Boxes, LayoutGrid, LogOut, type LucideIcon, Moon, Sun, UsersRound } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { AgentButton } from '../agent/AgentButton.tsx';
import { useTheme } from '../theme.ts';
import { classes } from '../ui/classes.ts';
import { Menu, MenuHeading, MenuItem } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { Logo } from './Logo.tsx';

interface RailItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** 哪些页面属于这一项。 */
  owns: RegExp;
  adminOnly?: boolean;
}

/** 左边窄栏的入口。只列做好了的页面，新的页面做好后在这里加一项。 */
const TOP: readonly RailItem[] = [
  {
    to: '/works',
    label: '作品',
    icon: LayoutGrid,
    owns: /^\/(works|episodes|shots|characters|looks|locations)(\/|$)/,
  },
  { to: '/models', label: '模型', icon: Boxes, owns: /^\/models(\/|$)/, adminOnly: true },
];
/** 靠下的入口，不常用。 */
const BOTTOM: readonly RailItem[] = [
  { to: '/members', label: '成员', icon: UsersRound, owns: /^\/members(\/|$)/, adminOnly: true },
];

export function Rail({ user, onSignOut }: { user: CurrentUser; onSignOut: () => void }) {
  const show = (items: readonly RailItem[]) =>
    items
      .filter((item) => !item.adminOnly || user.role === 'admin')
      .map((item) => <RailLink key={item.to} {...item} />);
  return (
    <nav className="rail" aria-label="主导航">
      <Logo />
      {show(TOP)}
      <div className="rail-space" />
      <AgentButton />
      {show(BOTTOM)}
      <ThemeButton />
      <Menu
        side="right"
        align="end"
        trigger={
          <button
            type="button"
            className="avatar"
            aria-label={`账号：${user.username}（${ROLE_LABELS[user.role]}）`}
          >
            <span aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
          </button>
        }
      >
        <MenuHeading>
          {user.username}（{ROLE_LABELS[user.role]}）
        </MenuHeading>
        <MenuItem icon={LogOut} onSelect={onSignOut}>
          退出
        </MenuItem>
      </Menu>
    </nav>
  );
}

function RailLink({ to, label, icon: Icon, owns }: RailItem) {
  const { pathname } = useLocation();
  const active = owns.test(pathname);
  return (
    <Link
      to={to}
      className={classes('rail-item', active && 'active')}
      aria-current={pathname === to ? 'page' : active ? 'true' : undefined}
    >
      <Icon size={19} strokeWidth={1.8} aria-hidden />
      {label}
    </Link>
  );
}

function ThemeButton() {
  const { theme, setTheme } = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  const [Icon, label] = next === 'light' ? [Sun, '浅色'] : [Moon, '深色'];
  return (
    <Tooltip text={`换成${label}`} side="right">
      <button
        type="button"
        className="rail-item"
        aria-label={`换成${label}`}
        onClick={() => setTheme(next)}
      >
        <Icon size={19} strokeWidth={1.8} aria-hidden />
        {label}
      </button>
    </Tooltip>
  );
}
