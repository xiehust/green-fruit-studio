import type { ShotTab, ViewedPlace } from '@green-fruit/shared';
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { api } from './api.ts';
import { usePlace } from './shell/place.tsx';

/**
 * 告诉服务主人在看哪里，这样在 agent 里可以直接说“这个镜头太暗了”。只说作品、集、镜头和标签的编号，没有内容。
 * 说不到也没有关系，不显示错误。
 */
const windowId = crypto.randomUUID();
/** 换得很快时（按住方向键走过一排镜头），停下来才说。 */
const SETTLE_MS = 300;
/** 一直在同一处操作时，至少隔这么久才再说一次。换到这个窗口时马上说。 */
const AGAIN_MS = 20_000;

let place: ViewedPlace | null = null;
let sentAt = Number.NEGATIVE_INFINITY;
let timer: ReturnType<typeof setTimeout> | undefined;

function send() {
  clearTimeout(timer);
  timer = undefined;
  if (!place || document.visibilityState !== 'visible') return;
  sentAt = performance.now();
  // 不改数据，所以不用让页面跟着重新读。
  void api('POST', '/api/viewing', { body: { windowId, place }, isRead: true }).catch(() => {});
}

/** 关掉了这个窗口。 */
function forget() {
  clearTimeout(timer);
  timer = undefined;
  if (sentAt === Number.NEGATIVE_INFINITY) return;
  sentAt = Number.NEGATIVE_INFINITY;
  // 页面马上就没有了，要浏览器替它发完。
  void fetch('/api/viewing', {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ windowId, place: null }),
  }).catch(() => {});
}

/** 现在打开的镜头和标签。同时只有一个。 */
let shot: { shotId: string; tab: ShotTab } | null = null;
let onShot = () => {};

/** 由 ShotProvider 说。 */
export function useViewedShot(shotId: string, tab: ShotTab) {
  useEffect(() => {
    const own = { shotId, tab };
    shot = own;
    onShot();
    return () => {
      if (shot !== own) return;
      shot = null;
      onShot();
    };
  }, [shotId, tab]);
}

/** 放在外壳里，登录之后一直在。 */
export function useReportViewing() {
  const { workId, episodeId } = usePlace();
  const { pathname, search } = useLocation();
  useEffect(() => {
    onShot = () => {
      place = {
        path: `${pathname}${search}`,
        workId,
        episodeId: workId && episodeId,
        shotId: shot?.shotId ?? null,
        tab: shot?.tab ?? null,
      };
      clearTimeout(timer);
      timer = setTimeout(send, SETTLE_MS);
    };
    onShot();
    return () => {
      onShot = () => {};
    };
  }, [pathname, search, workId, episodeId]);

  useEffect(() => {
    const onAct = ({ isTrusted }: Event) => {
      if (isTrusted && performance.now() - sentAt > AGAIN_MS && !timer) send();
    };
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    window.addEventListener('pointerdown', onAct, options);
    window.addEventListener('keydown', onAct, options);
    window.addEventListener('focus', send, options);
    window.addEventListener('pagehide', forget, options);
    return () => {
      // 退出登录了，服务自己会忘掉。
      listeners.abort();
      clearTimeout(timer);
      timer = undefined;
      place = null;
      sentAt = Number.NEGATIVE_INFINITY;
    };
  }, []);
}
