/**
 * 分清页面上的变动是人做的，还是页面自己变的。
 */
let actedAt = Number.NEGATIVE_INFINITY;
let jumpedAt = Number.NEGATIVE_INFINITY;

/** 页面打开时调用一次。只认真的操作，脚本发出的不算。 */
export function watchActions() {
  const note = (event: Event) => {
    if (event.isTrusted) actedAt = performance.now();
  };
  for (const type of ['pointerdown', 'click', 'keydown']) {
    window.addEventListener(type, note, { capture: true, passive: true });
  }
}

/** 人刚刚点过或按过什么，马上发生的变化就算是人做的。后退不算：分不清是不是页面自己退的。 */
export const hasJustActed = () => performance.now() - actedAt < 500;

/**
 * 页面自己滚到另一处，例如点了“去处理”。都用它，不直接调用 scrollIntoView：滚过来之后，付费按钮可能正好在鼠标
 * 下面，要过一会儿才能点。
 */
export function scrollByPage(target: Element | null | undefined, options: ScrollIntoViewOptions) {
  if (!target) return;
  jumpedAt = performance.now();
  target.scrollIntoView(options);
}
/** 连滚带停一秒左右。 */
export const isPageScrolling = () => performance.now() - jumpedAt < 1000;
