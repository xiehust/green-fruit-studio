import { PassThrough } from 'node:stream';
import type { Database } from '@green-fruit/db';
import {
  CHANGES_BEAT_MS,
  type Change,
  type ChangesMessage,
  type CurrentUser,
  viewingInputSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser, readSignedIn } from '../access.ts';
import type { ChangeFeed, TimedChange } from '../change-feed.ts';
import { onClosed } from '../on-closed.ts';
import type { ViewingRecord } from '../viewing.ts';

/** 登录是不是还有效，平时隔这么久查一次。退出和停用账号时数据库会通知，马上就查。 */
const RECHECK_MS = 60_000;
/** 一个人同时开着的连接。一个浏览器平时只开一个，多了去掉最早的，不让一个人把服务占满。 */
const STREAMS_PER_USER = 20;
/** 网页收得太慢，攒了这么多还没有收走，就断开。它会重连，再从头读一次。 */
const MAX_WAITING_BYTES = 256 * 1024;

const querySchema = z.object({ ago: z.coerce.number().int().min(0).max(1e9).default(1e9) });

interface Stream {
  body: PassThrough;
  sessionId: string;
  user: CurrentUser;
}

/** 这个人能不能知道它变了。现在登录的人看得到全部作品；以后作品分人看时，在这里照着过滤。 */
function canSee({ role }: CurrentUser, { kind }: Change): boolean {
  if (kind === 'sessions') return false;
  return kind !== 'members' || role === 'admin';
}

/** 哪里变了就告诉打开着的网页，以及网页告诉这里主人在看哪里。 */
export function changeRoutes(
  app: FastifyInstance,
  { db, feed, viewing }: { db: Kysely<Database>; feed: ChangeFeed; viewing: ViewingRecord },
) {
  const streams = new Set<Stream>();

  function drop(stream: Stream) {
    streams.delete(stream);
    stream.body.end();
  }
  function send(stream: Stream, message: ChangesMessage) {
    if (stream.body.readableLength > MAX_WAITING_BYTES) return stream.body.destroy();
    stream.body.write(`data: ${JSON.stringify(message)}\n\n`);
  }
  function sendChanges(stream: Stream, changes: readonly TimedChange[]) {
    const now = performance.now();
    const visible = changes
      .filter((change) => canSee(stream.user, change))
      .map(({ at, ...change }) => ({ ...change, agoMs: Math.floor(now - at) }));
    if (visible.length > 0) send(stream, { type: 'changes', changes: visible });
  }

  /** 登录已经失效的，断开连接，也不再记得它在看哪里。查不出来的也断开，不能一直开着。 */
  async function checkSignedIn() {
    const checked = [...streams];
    const sessionIds = new Set([
      ...checked.map(({ sessionId }) => sessionId),
      ...viewing.sessionIds(),
    ]);
    let signedIn: Map<string, CurrentUser>;
    try {
      signedIn = await readSignedIn(db, [...sessionIds]);
    } catch (error) {
      app.log.warn({ err: error }, '查不了登录是不是还有效，先断开网页的连接');
      for (const stream of checked) drop(stream);
      return;
    }
    for (const stream of checked) {
      const user = signedIn.get(stream.sessionId);
      if (user) stream.user = user;
      else drop(stream);
    }
    for (const sessionId of sessionIds) {
      if (!signedIn.has(sessionId)) viewing.forgetSession(sessionId);
    }
  }

  feed.listen({
    onChanges(changes) {
      for (const stream of streams) sendChanges(stream, changes);
      if (changes.some(({ kind }) => kind === 'sessions' || kind === 'members')) {
        void checkSignedIn();
      }
    },
    onLost() {
      for (const stream of streams) send(stream, { type: 'lost' });
    },
    onBack() {
      for (const stream of streams) send(stream, { type: 'live', missed: true });
      // 断开的时候，退出和停用的通知也收不到。
      void checkSignedIn();
    },
  });
  const beat = setInterval(() => {
    for (const stream of streams) send(stream, { type: 'beat' });
  }, CHANGES_BEAT_MS);
  const recheck = setInterval(() => void checkSignedIn(), RECHECK_MS);
  beat.unref();
  recheck.unref();
  app.addHook('onListen', async () => feed.start());
  // 不先断开的话，关闭会一直等它们结束。
  app.addHook('preClose', async () => {
    clearInterval(beat);
    clearInterval(recheck);
    for (const stream of streams) drop(stream);
    await feed.close();
  });

  /** ago：网页手上的内容是多少毫秒以前读的，只补说那之后变的。 */
  app.get('/api/changes', async (request, reply) => {
    const { ago } = querySchema.parse(request.query);
    const stream: Stream = {
      body: new PassThrough(),
      sessionId: request.session.sessionId,
      user: currentUser(request),
    };
    streams.add(stream);
    stream.body.on('close', () => streams.delete(stream));
    onClosed(reply, () => stream.body.destroy());
    // 对方走了，写不进去，不用管。
    stream.body.on('error', () => {});
    const own = [...streams].filter(({ user }) => user.id === stream.user.id);
    for (const oldest of own.slice(0, -STREAMS_PER_USER)) drop(oldest);

    feed.start();
    if (feed.isLive) {
      const missed = feed.changesWithin(ago);
      send(stream, { type: 'live', missed: missed === null });
      if (missed) sendChanges(stream, missed);
    } else send(stream, { type: 'lost' });
    // 检查登录之后、放进 streams 之前，可能刚好退出了。
    void checkSignedIn();
    return reply
      .header('content-type', 'text/event-stream; charset=utf-8')
      .header('x-accel-buffering', 'no')
      .send(stream.body);
  });

  app.post('/api/viewing', async (request, reply) => {
    const { windowId, place } = viewingInputSchema.parse(request.body);
    const { id } = currentUser(request);
    viewing.report({ id, sessionId: request.session.sessionId }, windowId, place);
    return reply.code(204).send();
  });
}
