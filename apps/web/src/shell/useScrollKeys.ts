import { type RefObject, useEffect } from 'react';

/** 这几个键在链接和按钮上没有别的用处。空格不一样，在按钮上是按下。 */
const PAGE_KEYS = new Set(['PageDown', 'PageUp', 'Home', 'End']);
const SCROLL_KEYS = new Set([...PAGE_KEYS, ' ', 'ArrowDown', 'ArrowUp']);

/**
 * 滚动的是中间的内容，不是整个网页，所以刚打开页面、或者点过导航之后，按 PageDown 和空格默认不会动。
 * 这时先把焦点放到内容上，接着由浏览器自己滚动。
 */
export function useScrollKeys(main: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const focusContent = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as Element;
      const isNowhere = target === document.body || target === main.current;
      const isNavigation = target.closest('.rail, .topbar') !== null;
      if (!(isNowhere ? SCROLL_KEYS : isNavigation ? PAGE_KEYS : new Set()).has(event.key)) return;
      main.current
        ?.querySelector<HTMLElement>('.page-scroll, .workspace-main')
        ?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', focusContent);
    return () => window.removeEventListener('keydown', focusContent);
  }, [main]);
}
