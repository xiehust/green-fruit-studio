import { useEffect, useId } from 'react';
import { useBlocker } from 'react-router';

/** 正在显示的、有未保存内容的表单。 */
const unsavedForms = new Set<string>();

/**
 * 登记一个表单有没有未保存的内容。有的话，离开页面前会先确认。
 * useVersionedForm 和 useCreate 已经调用，用它们的页面不用再接。
 */
export function useUnsaved(unsaved: boolean) {
  const id = useId();
  useEffect(() => {
    if (!unsaved) return;
    unsavedForms.add(id);
    // 关闭、刷新或跳到别的网站时，由浏览器询问，文字由浏览器决定。
    const askBrowser = (event: BeforeUnloadEvent) => {
      if (unsavedForms.has(id)) event.preventDefault();
    };
    window.addEventListener('beforeunload', askBrowser);
    return () => {
      unsavedForms.delete(id);
      window.removeEventListener('beforeunload', askBrowser);
    };
  }, [id, unsaved]);
}

/** 没有未保存的内容，或者用户同意放弃时，返回 true。 */
export function confirmLeave(): boolean {
  return unsavedForms.size === 0 || window.confirm('有未保存的修改，离开后会丢失。确定要离开吗？');
}

/** 用户已经在别处确认过，例如删除正在编辑的内容，离开时不再询问。 */
export function discardUnsaved() {
  unsavedForms.clear();
}

/** 点链接、前进和后退时先确认。整个界面只用一次，因为 React Router 只支持一个拦截。 */
export function useLeaveGuard() {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      unsavedForms.size > 0 && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (confirmLeave()) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
}
