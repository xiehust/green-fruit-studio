import type { ReactNode } from 'react';
import { NavLink } from 'react-router';

/** 每个标签是一个页面，有自己的地址。 */
export function PageTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: readonly {
    to: string;
    label: string;
    /** 名字后面的小标签。 */
    badge?: ReactNode;
    /** 地址更长的页面也算在这个标签里。 */
    owns?: boolean;
  }[];
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={!tab.owns} className="tab">
          {tab.label}
          {tab.badge}
        </NavLink>
      ))}
    </nav>
  );
}
