import { type ReactNode, useEffect, useRef } from 'react';
import { scrollByPage } from '../ui/movement.ts';

/** 出现时如果在屏幕外，就滚过去。提示在上面、按钮在下面时用。 */
export function InView({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollByPage(box.current, { block: 'nearest' });
  }, []);
  return <div ref={box}>{children}</div>;
}
