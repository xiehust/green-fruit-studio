import type { ViewedPlace, Viewing } from '@green-fruit/shared';

/** 一次登录最多记这么多个窗口，多了去掉最早的。 */
const WINDOWS_PER_SESSION = 50;

interface Seen {
  userId: string;
  sessionId: string;
  place: ViewedPlace;
  at: number;
}

export type ViewingRecord = ReturnType<typeof createViewing>;

/**
 * 每个人在看哪里，由打开着的网页告诉这里。只放在内存里，不写进数据库；重新启动之后，页面有操作时会再说。
 * 里面的编号是网页说的，没有核对过，用之前要照常读一次。
 */
export function createViewing(now: () => number = Date.now) {
  const windows = new Map<string, Seen>();

  return {
    /** 一个窗口打开了一处，或者主人在里面有操作。place 为 null 时是关掉了。 */
    report(
      { id: userId, sessionId }: { id: string; sessionId: string },
      windowId: string,
      place: ViewedPlace | null,
    ) {
      const key = `${sessionId} ${windowId}`;
      // 先删再加，Map 里就按最近操作的先后排着。
      windows.delete(key);
      if (!place) return;
      windows.set(key, { userId, sessionId, place, at: now() });
      const own = [...windows].filter(([, seen]) => seen.sessionId === sessionId);
      for (const [oldest] of own.slice(0, -WINDOWS_PER_SESSION)) windows.delete(oldest);
    },

    /**
     * 最近有操作的那个窗口在看哪里，不管现在是不是在最前面：主人可能正在别的程序里打字。没有打开着的窗口时为
     * null。不写 userId 时看全部成员的。
     */
    readViewing(userId?: string): Viewing | null {
      const seen = [...windows.values()].findLast((one) => !userId || one.userId === userId);
      return seen ? { ...seen.place, at: new Date(seen.at).toISOString() } : null;
    },

    sessionIds: () => [...new Set([...windows.values()].map(({ sessionId }) => sessionId))],

    /** 退出登录了，那几个窗口不算。 */
    forgetSession(sessionId: string) {
      for (const [key, seen] of windows) if (seen.sessionId === sessionId) windows.delete(key);
    },
  };
}
