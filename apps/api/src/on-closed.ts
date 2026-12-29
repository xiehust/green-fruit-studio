import type { FastifyReply } from 'fastify';

/**
 * 回答发完，或者对方中途断开时，执行一次。返回的函数用来取消。
 *
 * 不能直接用 reply.raw.once('close')：在这之前已经查过登录和数据库，对方可能那时就断开了，不会再通知。
 */
export function onClosed({ raw }: FastifyReply, run: () => void): () => void {
  if (raw.closed) {
    run();
    return () => {};
  }
  raw.once('close', run);
  return () => raw.off('close', run);
}
