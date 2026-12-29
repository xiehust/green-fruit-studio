import { type ReactNode, type Ref, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { classes } from '../ui/classes.ts';
import { PageBoundary } from './PageBoundary.tsx';

/** 浏览器标签页上的名字。 */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · 漫剧创作` : '漫剧创作';
  }, [title]);
}

/** 普通页面：标题在上，内容往下排，整页滚动。 */
export function Page({
  title,
  back,
  actions,
  narrow = false,
  children,
}: {
  title: string;
  /** 标题上面的返回链接。 */
  back?: ReactNode;
  /** 标题右边的按钮。 */
  actions?: ReactNode;
  /** 以填写为主的页面，太宽不好读。 */
  narrow?: boolean;
  children: ReactNode;
}) {
  useTitle(title);
  return (
    <div className="page-scroll" tabIndex={-1}>
      <div className={classes('page', narrow && 'narrow')}>
        {back && <div className="back">{back}</div>}
        <header className="page-header">
          <h1>{title}</h1>
          {actions && <div className="page-actions">{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  );
}

/**
 * 工作区：左边列表，中间主要内容，右边要填的，各自滚动。下面可以有一条确认用的操作栏。
 * 左边的列表由 WorkspaceLayout 放，换到同一个列表里的另一项时，它不会重建。
 */
export function Workspace({
  title,
  inspector,
  inspectorLabel,
  footer,
  inert = false,
  mainRef,
  children,
}: {
  title: string;
  /** 没有时不占位置。 */
  inspector?: ReactNode;
  inspectorLabel?: string;
  footer?: ReactNode;
  /** 正在提交，不接受操作。 */
  inert?: boolean;
  /** 中间那一栏，要量它有多大时用。 */
  mainRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  useTitle(title);
  return (
    <>
      <div ref={mainRef} className="workspace-main" tabIndex={-1} inert={inert}>
        {children}
      </div>
      {inspector && (
        <section className="inspector" aria-label={inspectorLabel} inert={inert}>
          {inspector}
        </section>
      )}
      {footer && (
        <div className="workspace-footer" inert={inert}>
          {footer}
        </div>
      )}
    </>
  );
}

/** 镜头页，或者角色、造型和地点的页面：左边是同一份列表，右边随地址换。下面的 footer 换页时也不会重建。 */
export function WorkspaceLayout({ side, footer }: { side: ReactNode; footer?: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <div className="workspace">
      {side}
      <PageBoundary resetKey={pathname}>
        <Outlet />
      </PageBoundary>
      {footer && <div className="workspace-footer">{footer}</div>}
    </div>
  );
}
