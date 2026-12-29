import { CHANGES_CHANNEL } from '@green-fruit/db';
import type { Change } from '@green-fruit/shared';
import type { FastifyBaseLogger } from 'fastify';
import pg from 'pg';
import { z } from 'zod';

/** 这么久之内的合成一次。 */
const MERGE_MS = 200;
/** 最近变了什么留这么久：网页断开一小会儿再连上时，只补说漏掉的。 */
const KEEP_MS = 60_000;
const KEEP_AT_MOST = 2000;
/** 网页说从多久以前开始漏的，路上还要花一点时间，所以多补一些。多补的它自己会跳过。 */
const MARGIN_MS = 5000;
/** 数据库没有回应、连接又没有断开时，靠它发现。 */
const CHECK_MS = 30_000;
const CHECK_QUERY = { text: 'select 1', query_timeout: 10_000 };
const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 10_000;

const payloadSchema = z.object({
  work: z.string().nullable(),
  episode: z.string().nullable(),
  kind: z.string(),
});

/** at 用 performance.now()，不受改系统时间的影响。 */
export interface TimedChange extends Change {
  at: number;
}

export interface FeedListener {
  onChanges: (changes: TimedChange[]) => void;
  /** 和数据库断开了。 */
  onLost: () => void;
  /** 又连上了。断开时变了什么不知道，所以都要重新读。 */
  onBack: () => void;
}

export type ChangeFeed = ReturnType<typeof createChangeFeed>;

/**
 * 从数据库收“哪里变了”的通知，合并之后告诉每个听的人。整个接口服务只用一个连接，不占连接池；断了自己重连。
 */
export function createChangeFeed(pool: pg.Pool, log: FastifyBaseLogger) {
  const listeners = new Set<FeedListener>();
  /** 最近变了什么，按先后。 */
  let recent: TimedChange[] = [];
  /** 从这时起变了什么都在 recent 里。没有连上时为 null。 */
  let since: number | null = null;
  let pending = new Map<string, TimedChange>();
  let flushTimer: NodeJS.Timeout | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let checkTimer: NodeJS.Timeout | undefined;
  let client: pg.Client | null = null;
  let failures = 0;
  let isStarted = false;
  let isClosed = false;

  function flush() {
    flushTimer = undefined;
    const changes = [...pending.values()];
    pending = new Map();
    for (const listener of listeners) listener.onChanges(changes);
  }

  function receive(payload = '') {
    let change: Change;
    try {
      change = payloadSchema.parse(JSON.parse(payload));
    } catch (error) {
      return log.warn({ err: error }, '收到了看不懂的变化通知');
    }
    const at = performance.now();
    const { work, episode, kind } = change;
    const one = { work, episode, kind, at };
    recent.push(one);
    if (recent.length > KEEP_AT_MOST) {
      recent = recent.slice(-KEEP_AT_MOST / 2);
      since = recent[0]?.at ?? at;
    }
    pending.set(JSON.stringify([work, episode, kind]), one);
    flushTimer ??= setTimeout(flush, MERGE_MS);
  }

  function lose(lost: pg.Client, error: Error) {
    if (client !== lost) return;
    client = null;
    clearInterval(checkTimer);
    void lost.end().catch(() => {});
    if (isClosed) return;
    const wasLive = since !== null;
    since = null;
    recent = [];
    if (wasLive) for (const listener of listeners) listener.onLost();
    if (failures === 0) log.warn({ err: error }, '收变化通知的数据库连接断开了，正在重连');
    retryTimer = setTimeout(connect, Math.min(FIRST_RETRY_MS * 2 ** failures, LAST_RETRY_MS));
    failures += 1;
  }

  function connect() {
    // 连接池也是这样建连接的，参数里有密码，不写进日志。
    const next = new pg.Client(pool.options);
    client = next;
    // 正在关的旧连接也可能再报错，没有监听会让整个进程退出。
    next.on('error', (error) => lose(next, error));
    next.on('end', () => lose(next, new Error('连接已经关闭')));
    next.on('notification', ({ payload }) => receive(payload));
    const open = async () => {
      await next.connect();
      await next.query(`listen ${CHANGES_CHANNEL}`);
      if (client !== next) return;
      since = performance.now();
      failures = 0;
      checkTimer = setInterval(() => {
        next.query(CHECK_QUERY).catch((error) => lose(next, error));
      }, CHECK_MS);
      for (const listener of listeners) listener.onBack();
    };
    open().catch((error) => lose(next, error));
  }

  return {
    get isLive() {
      return since !== null;
    },
    start() {
      if (isStarted || isClosed) return;
      isStarted = true;
      connect();
    },
    listen(listener: FeedListener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** 最近 agoMs 里变了什么。不能保证没有漏掉时为 null。 */
    changesWithin(agoMs: number): TimedChange[] | null {
      const now = performance.now();
      recent = recent.filter(({ at }) => at >= now - KEEP_MS);
      if (since === null || agoMs > KEEP_MS - MARGIN_MS || since > now - agoMs) return null;
      return recent.filter(({ at }) => at >= now - agoMs - MARGIN_MS);
    },
    async close() {
      isClosed = true;
      clearTimeout(flushTimer);
      clearTimeout(retryTimer);
      clearInterval(checkTimer);
      const last = client;
      client = null;
      await last?.end().catch(() => {});
    },
  };
}
