import { type AgentOverview, type CurrentUser, ROLE_LABELS } from '@green-fruit/shared';
import {
  Boxes,
  Info,
  LayoutGrid,
  ListTodo,
  LogOut,
  type LucideIcon,
  Moon,
  Sun,
  UsersRound,
} from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { AgentButton } from '../agent/AgentButton.tsx';
import { useAgent } from '../agent/AgentProvider.tsx';
import { useSession } from '../session.tsx';
import { useTheme } from '../theme.ts';
import { classes } from '../ui/classes.ts';
import { Menu, MenuHeading, MenuItem, MenuLink } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { Logo } from './Logo.tsx';

interface RailItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** 哪些页面属于这一项。 */
  owns: RegExp;
  adminOnly?: boolean;
  /** 要登录时才有，或者不用登录时才有。 */
  signIn?: boolean;
  /** 连过 agent 的人才看得到。 */
  agentOnly?: boolean;
  /** 有几件等着处理，写在图标角上。 */
  countOf?: (agent: AgentOverview) => number;
}

/** 左边窄栏的入口。只列做好了的页面，新的页面做好后在这里加一项。 */
const TOP: readonly RailItem[] = [
  {
    to: '/works',
    label: '作品',
    icon: LayoutGrid,
    owns: /^\/(works|episodes|shots|characters|looks|locations)(\/|$)/,
  },
  {
    to: '/approvals',
    label: '批准',
    icon: ListTodo,
    owns: /^\/approvals(\/|$)/,
    agentOnly: true,
    countOf: ({ approvals }) => approvals.total,
  },
  { to: '/models', label: '模型', icon: Boxes, owns: /^\/models(\/|$)/, adminOnly: true },
];
/** 靠下的入口，不常用。 */
const BOTTOM: readonly RailItem[] = [
  {
    to: '/members',
    label: '成员',
    icon: UsersRound,
    owns: /^\/members(\/|$)/,
    adminOnly: true,
    signIn: true,
  },
  // 要登录时在账号的菜单里。
  { to: '/about', label: '关于', icon: Info, owns: /^\/about(\/|$)/, signIn: false },
];

export function Rail({ onSignOut }: { onSignOut: () => void }) {
  const { user, needsSignIn } = useSession();
  const { data: agent } = useAgent();
  const show = (items: readonly RailItem[]) =>
    items
      .filter((item) => !item.adminOnly || user.role === 'admin')
      .filter((item) => !item.agentOnly || agent?.hasConnected)
      .filter((item) => item.signIn === undefined || item.signIn === needsSignIn)
      .map((item) => (
        <RailLink key={item.to} {...item} count={agent && item.countOf ? item.countOf(agent) : 0} />
      ));
  return (
    <nav className="rail" aria-label="主导航">
      <Logo />
      {show(TOP)}
      <div className="rail-space" />
      <AgentButton />
      {show(BOTTOM)}
      <ThemeButton />
      {needsSignIn && <AccountMenu user={user} onSignOut={onSignOut} />}
    </nav>
  );
}

function AccountMenu({ user, onSignOut }: { user: CurrentUser; onSignOut: () => void }) {
  return (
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
      <MenuLink icon={Info} to="/about">
        关于
      </MenuLink>
      <MenuItem icon={LogOut} onSelect={onSignOut}>
        退出
      </MenuItem>
    </Menu>
  );
}

function RailLink({ to, label, icon: Icon, owns, count }: RailItem & { count: number }) {
  const { pathname } = useLocation();
  const active = owns.test(pathname);
  return (
    <Link
      to={to}
      className={classes('rail-item', active && 'active')}
      aria-current={pathname === to ? 'page' : active ? 'true' : undefined}
      aria-label={count > 0 ? `${label}，${count} 份等着` : undefined}
    >
      <Icon size={19} strokeWidth={1.8} aria-hidden />
      {label}
      {count > 0 && (
        <span className="rail-count" aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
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
