import type { ReferenceSummary, WorkSettings } from '@green-fruit/shared';
import { Plus } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router';
import { APPROVAL_LOOKS, DisabledBadge } from './ApprovalBadge.tsx';
import { ImageThumb } from './MediaPlayer.tsx';
import { useBackground } from './shell/background.ts';
import { NotLoaded } from './shell/NotLoaded.tsx';
import { usePlace } from './shell/place.tsx';
import { classes } from './ui/classes.ts';
import { scrollByPage } from './ui/movement.ts';
import { changesInWork } from './useKeepFresh.ts';

/** 角色和地点各页左边的列表：看得到每一个有没有定稿，点一下就换过去。 */
export function SettingsSide() {
  const { workId } = usePlace();
  const {
    data: settings,
    failed,
    retry,
  } = useBackground<WorkSettings>(
    workId && `/api/works/${workId}/settings`,
    changesInWork(workId, 'settings'),
  );
  return (
    <nav className="side" aria-label="角色和地点">
      <header className="side-header">
        {workId ? <Link to={`/works/${workId}/settings`}>全部设定</Link> : '全部设定'}
      </header>
      {failed && <NotLoaded what={settings ? '最新的列表' : '列表'} onRetry={retry} />}
      {settings && workId && (
        <>
          <Heading title="角色" add="新建角色" to={`/works/${workId}/characters/new`} />
          {settings.characters.map((character) => (
            <div key={character.id} className="side-group">
              <SideLink to={`/characters/${character.id}`} className="side-parent">
                <span className="side-name">{character.name}</span>
                {character.disabledAt && <DisabledBadge />}
              </SideLink>
              {character.looks.map((look) => (
                <Item key={look.id} item={look} to={`/looks/${look.id}`} />
              ))}
            </div>
          ))}
          <Heading title="地点" add="新建地点" to={`/works/${workId}/locations/new`} />
          {settings.locations.map((location) => (
            <Item key={location.id} item={location} to={`/locations/${location.id}`} />
          ))}
        </>
      )}
    </nav>
  );
}

function Heading({ title, add, to }: { title: string; add: string; to: string }) {
  return (
    <div className="side-heading">
      <h2>{title}</h2>
      <Link to={to} className="button quiet small icon-only" aria-label={add} title={add}>
        <Plus size={15} aria-hidden />
      </Link>
    </div>
  );
}

function Item({ item, to }: { item: ReferenceSummary; to: string }) {
  const { label, tone, icon: Icon } = APPROVAL_LOOKS[item.status];
  return (
    <SideLink to={to} className="side-item">
      <ImageThumb imageId={item.imageId} />
      <span className="side-text">
        <span className="side-name">{item.name}</span>
        <span className="side-note">{item.disabledAt ? '已停用' : label}</span>
      </span>
      {!item.disabledAt && <Icon size={16} className={`tone-${tone}`} aria-hidden />}
    </SideLink>
  );
}

/** 列表里的一行，标出现在看的是哪一个，并让它留在看得见的地方。 */
export function SideLink({
  to,
  className,
  children,
}: {
  to: string;
  className: string;
  children: ReactNode;
}) {
  const active = useLocation().pathname === to;
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (active) scrollByPage(link.current, { block: 'nearest' });
  }, [active]);
  return (
    <Link
      ref={link}
      to={to}
      className={classes(className, active && 'active')}
      aria-current={active ? 'page' : undefined}
    >
      {children}
    </Link>
  );
}
