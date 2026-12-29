import { useEffect, useState } from 'react';

/** 播放时这么久没有动鼠标和键盘，就把按钮收起来。 */
const IDLE_MS = 2500;

function toggleImmersive() {
  // 浏览器或系统不允许时没有反应，窗口里照样能看。
  if (document.fullscreenElement) void document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

/**
 * 占满整个屏幕，按钮盖在画面上，不动时收起来。用整个网页去占满，不只用这一块，否则挂在网页末尾的提示
 * 会看不见。
 */
export function useImmersive(isPlaying: boolean) {
  const [isImmersive, setIsImmersive] = useState(document.fullscreenElement !== null);
  const [isIdle, setIsIdle] = useState(false);
  useEffect(() => {
    const update = () => setIsImmersive(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    if (!isImmersive || !isPlaying) return;
    let timer: ReturnType<typeof setTimeout>;
    const stir = () => {
      setIsIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIsIdle(true), IDLE_MS);
    };
    stir();
    const events = ['pointermove', 'pointerdown', 'keydown'] as const;
    for (const event of events) window.addEventListener(event, stir);
    return () => {
      clearTimeout(timer);
      setIsIdle(false);
      for (const event of events) window.removeEventListener(event, stir);
    };
  }, [isImmersive, isPlaying]);
  return { isImmersive, isIdle, toggle: toggleImmersive };
}
