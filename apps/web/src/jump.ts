import { createContext, useContext } from 'react';

/** 移到这一页的另一处，并把焦点放过去。 */
export function moveTo(target: HTMLElement | null, behavior: ScrollBehavior = 'smooth') {
  target?.scrollIntoView({ behavior, block: 'start' });
  target?.focus({ preventScroll: true });
}

/** 按编号移过去。要去的地方可能在没打开的标签里，由放标签的那一层先打开它。 */
export const JumpContext = createContext<(id: string) => void>((id) =>
  moveTo(document.getElementById(id)),
);
export const useJump = () => useContext(JumpContext);
