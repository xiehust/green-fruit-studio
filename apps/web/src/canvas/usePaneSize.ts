import { type RefObject, useLayoutEffect, useState } from 'react';

/** 一块地方现在多宽多高，随窗口和旁边的栏变化。还没有量过时为 null。 */
export function usePaneSize(element: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const pane = element.current;
    if (!pane) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = pane;
      setSize((before) =>
        before?.width === width && before.height === height ? before : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [element]);
  return size;
}
