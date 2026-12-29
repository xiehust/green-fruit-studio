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
  heading: Heading = 'h2',
}: {
  title: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  /** 在别的标题下面时，用低一级的。 */
  heading?: 'h2' | 'h4';
}) {
  return (
    <header className="panel-header">
      <Heading>{title}</Heading>
      {note && <span className="muted">{note}</span>}
      {actions && <div className="panel-actions">{actions}</div>}
    </header>
  );
}
