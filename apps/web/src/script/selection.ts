import { scrollByPage } from '../ui/movement.ts';

/** 三栏互相定位：现在看的是哪个镜头、哪几段原文，由哪一栏点出来的。 */
export interface Selection {
  shotId: string | null;
  /** 要标出来的原文。 */
  paragraphs: readonly number[];
  issueKey: string | null;
  from: 'source' | 'shots' | 'issues' | null;
}

export const NO_SELECTION: Selection = {
  shotId: null,
  paragraphs: [],
  issueKey: null,
  from: null,
};

/** 已经看得到就不动，看不到才滚到中间。 */
export function reveal(element: Element | null | undefined) {
  const pane = element?.closest('[data-pane]');
  if (!element || !pane) return;
  const [box, view] = [element.getBoundingClientRect(), pane.getBoundingClientRect()];
  const isVisible = box.top >= view.top + 48 && box.bottom <= view.bottom - 16;
  if (!isVisible) scrollByPage(element, { block: 'center' });
}
