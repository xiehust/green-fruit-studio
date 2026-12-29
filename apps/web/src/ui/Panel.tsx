import type { ComponentProps, ReactNode } from 'react';
import { classes } from './classes.ts';

/** 一块内容，有边框和底色。 */
export function Panel({
  title,
  note,
  actions,
  children,
  className,
  ...props
}: Omit<ComponentProps<'section'>, 'title'> & {
  title?: ReactNode;
  /** 标题后面的一句说明。 */
  note?: ReactNode;
  /** 标题右边的按钮。 */
  actions?: ReactNode;
}) {
  return (
    <section {...props} className={classes('panel', className)}>
      {title && <PanelHeader title={title} note={note} actions={actions} />}
      {children}
    </section>
  );
}

export function PanelHeader({
  title,
  note,
  actions,
}: {
  title: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="panel-header">
      <h2>{title}</h2>
      {note && <span className="muted">{note}</span>}
      {actions && <div className="panel-actions">{actions}</div>}
    </header>
  );
}
