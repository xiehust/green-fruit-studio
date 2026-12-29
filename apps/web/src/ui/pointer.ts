/**
 * 鼠标或手指正按着什么：拖镜头、拖时间条、选文字，或者按下去还没有松开。这时页面不能自己变，手底下的东西会跑掉，
 * 点的那一下也会落空。
 */
let isPressed = false;
/** 浏览器自己的拖动。开始之后，它会说指针取消了，其实还没有松手。 */
let isDragging = false;
let waiting: (() => void)[] = [];

function settle() {
  if (isPressed || isDragging) return;
  const ready = waiting;
  waiting = [];
  for (const go of ready) go();
}
function release() {
  isPressed = false;
  // 松开之后紧接着才是 click，等它处理完。
  if (waiting.length > 0) setTimeout(settle);
}
function drop() {
  isDragging = false;
  release();
}

/** 页面打开时调用一次。 */
export function watchPointer() {
  const on = (type: string, listener: (event: Event) => void) =>
    window.addEventListener(type, listener, { capture: true, passive: true });
  on('pointerdown', () => {
    isPressed = true;
  });
  on('pointerup', release);
  on('pointercancel', release);
  on('dragstart', () => {
    isDragging = true;
  });
  on('dragend', drop);
  // 在窗口外面松开的，收不到松开。页面里的输入框失去焦点也会经过这里，那不算。
  on('blur', ({ target }) => {
    if (target === window) drop();
  });
  on('pointermove', (event) => {
    if (isPressed && (event as PointerEvent).buttons === 0) release();
  });
}

/** 没有按着时马上接着做；按着时，松开之后再做。 */
export const untilReleased = (): Promise<void> | undefined =>
  isPressed || isDragging ? new Promise((resolve) => waiting.push(resolve)) : undefined;
