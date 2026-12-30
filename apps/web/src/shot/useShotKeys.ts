import { useEffect, useRef } from 'react';

/** 滑块、单选之类：方向键有自己的用处，数字没有。 */
const NOT_TYPED = '[type=range], [type=radio], [type=checkbox], [type=button], [type=submit]';
/** 写字的地方，每个键都是字。 */
const TYPED = `input:not(${NOT_TYPED}), textarea, select, audio, [contenteditable="true"], [role=combobox]`;
const OWN_ARROWS = 'input, [role=slider], [role=tablist], [role=application]';
/** 空格有自己的用处。进度条上没有，所以也用来播放。 */
const OWN_SPACE = 'input:not([type=range]), [role=slider], [role=tab]';
const LAYERS = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]';

/**
 * 分镜页的快捷键：空格播放，左右键逐帧，数字键选用。写字时、有弹出层时都不起作用。
 *
 * 空格在按钮上本来是按下。但用鼠标点过“选用”之后，焦点还留在上面，这时按空格是想播放，不能又按一次变成
 * 取消选用。所以只有用键盘走到的按钮，空格才算按下。
 */
export function useShotKeys(actions: {
  toggle: () => void;
  step: (frames: number) => void;
  choose: (number: number) => void;
}) {
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    let clicked: Element | null = null;
    const onPointer = (event: PointerEvent) => {
      clicked = (event.target as Element | null)?.closest('button, a, summary') ?? null;
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target !== clicked) clicked = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as Element;
      if (document.querySelector(LAYERS)) return;
      if (target.closest(TYPED) || target.closest('.preview, .previz')) return;
      const act = () => {
        const { toggle, step, choose } = latest.current;
        if (event.key === ' ') {
          if (target.closest(OWN_SPACE)) return false;
          const button = target.closest('button, summary');
          if (button && button !== clicked) return false;
          if (!event.repeat) toggle();
          return true;
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          if (target.closest(OWN_ARROWS)) return false;
          step((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1));
          return true;
        }
        if (/^[1-9]$/.test(event.key) && !event.repeat) {
          choose(Number(event.key));
          return true;
        }
        return false;
      };
      if (act()) event.preventDefault();
    };
    // 按钮在松开空格时才算按下，所以松开时也要拦。
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' && clicked !== null && event.target === clicked) event.preventDefault();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('focusin', onFocus, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('focusin', onFocus, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);
}
