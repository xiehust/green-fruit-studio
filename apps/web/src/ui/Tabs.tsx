import { Tabs as Base } from '@base-ui/react/tabs';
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

export interface TabItem<T extends string> {
  value: T;
  label: string;
  /** 名字后面的数量之类。 */
  note?: ReactNode;
  children: ReactNode;
}

/** 同一处的几块内容，一次看一块。没打开的也留着，所以写到一半的内容不会没有。左右方向键移动，回车打开。 */
export function Tabs<T extends string>({
  label,
  value,
  onChange,
  tabs,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  tabs: readonly TabItem<T>[];
}) {
  return (
    <Base.Root className="tabbed" value={value} onValueChange={(next) => onChange(next as T)}>
      <Base.List className="tabs" aria-label={label}>
        {tabs.map((tab) => (
          <Base.Tab key={tab.value} value={tab.value} className="tab">
            {tab.label}
            {tab.note}
          </Base.Tab>
        ))}
      </Base.List>
      {tabs.map((tab) => (
        <Base.Panel
          key={tab.value}
          value={tab.value}
          keepMounted
          data-tab={tab.value}
          className="tab-panel"
        >
          {tab.children}
        </Base.Panel>
      ))}
    </Base.Root>
  );
}
