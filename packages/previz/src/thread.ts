import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { ShotSpan } from './vocabulary.ts';
import type { Made, Reply, Request, Shown } from './worker.ts';

/*
 * agent 的代码和画图都在单独的线程里：里面算多久都不挡住网页的请求，超过时间或内存就整个结束。
 */

/** 解释器自己到 3 秒就停，这是万一停不下来时的最后一道。 */
const MAKE_MS = 15_000;
/** 平常一帧零点几秒。 */
const FRAME_MS = 30_000;
const MEMORY_MB = 512;
/** 同时最多做几份，其余的排队；排得太多就请人过一会儿再来。 */
const RUNNING_MAX = 2;
const SHEETS_WAITING_MAX = 10;
/** agent 排着写白模时一直占着一个数据库连接，所以只能排几份，不能把连接占满。 */
const MAKES_WAITING_MAX = 3;

export class TooBusyError extends Error {}
/** 代码有问题，没有做成。message 直接给 agent 看。 */
export class PrevizCodeError extends Error {}

let running = 0;
const queue: (() => void)[] = [];
/** signal 一响就不等了，也不算了，抛出它的 reason。 */
async function inTurn<T>(
  waitingMax: number,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  if (running >= RUNNING_MAX) {
    if (queue.length >= waitingMax) throw new TooBusyError('正在做的白模太多了，请过一会儿再试');
    await new Promise<void>((resolve, reject) => {
      const giveUp = () => {
        queue.splice(queue.indexOf(enter), 1);
        reject(signal?.reason);
      };
      // 名额直接交给排在最前面的。
      const enter = () => {
        signal?.removeEventListener('abort', giveUp);
        resolve();
      };
      queue.push(enter);
      signal?.addEventListener('abort', giveUp, { once: true });
    });
  } else running += 1;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}

function start(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    // 里面跑的是外面来的代码，用不到主密钥和数据库密码。
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
  });
  const onAbort = () => void worker.terminate();
  signal?.addEventListener('abort', onAbort, { once: true });
  /** 一次只问一件事。 */
  const ask = (request: Request, timeoutMs: number): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const done = (act: () => void) => {
        clearTimeout(timer);
        worker.off('message', onMessage).off('error', onError).off('exit', onExit);
        act();
      };
      const onMessage = (reply: Reply) => done(() => resolve(reply));
      const onError = (error: NodeJS.ErrnoException) =>
        done(() => {
          if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') {
            resolve({ problem: '用的内存太多，已经停下。请少建一些东西' });
          } else reject(error);
        });
      const onExit = () =>
        done(() =>
          reject(signal?.aborted ? signal.reason : new Error('画白模的线程没有给出结果就结束了')),
        );
      const timer = setTimeout(
        () => done(() => resolve({ problem: '算了太久还没有完，已经停下。请写得简单一些' })),
        timeoutMs,
      );
      worker.on('message', onMessage).on('error', onError).on('exit', onExit);
      worker.postMessage(request);
    });
  const stop = () => {
    signal?.removeEventListener('abort', onAbort);
    return worker.terminate();
  };
  return { ask, stop };
}

/** 跑一遍 agent 的代码，算好每一帧。代码有问题时抛出 PrevizCodeError。 */
export function makePreviz(
  code: string,
  { shots, aspect }: { shots: readonly ShotSpan[]; aspect: number },
  signal?: AbortSignal,
): Promise<Made> {
  return inTurn(MAKES_WAITING_MAX, signal, async () => {
    const thread = start(signal);
    try {
      const reply = await thread.ask({ make: { code, shots, aspect } }, MAKE_MS);
      if ('problem' in reply) throw new PrevizCodeError(reply.problem);
      if (!('made' in reply)) throw new Error('线程的回答不对');
      return reply.made;
    } finally {
      await thread.stop();
    }
  });
}

/** 画几帧拼图用的。和跑代码的排同一个队，免得一下子开很多线程。 */
export function drawSheet(
  track: Uint8Array,
  size: { width: number; height: number },
  frames: readonly Shown[],
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  return inTurn(SHEETS_WAITING_MAX, signal, () =>
    Array.fromAsync(drawFrames(track, size, frames, { threads: 1, signal })),
  );
}

/** 画几张各不相同的，例如舞台上每个镜头一张。和上面排同一个队。isCutout 是只画人，别的透明。 */
export function drawStills(
  tracks: readonly Uint8Array[],
  size: { width: number; height: number; isCutout?: boolean },
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  return inTurn(SHEETS_WAITING_MAX, signal, async () => {
    const thread = start(signal);
    try {
      const drawn: Uint8Array[] = [];
      for (const track of tracks) {
        await thread.ask({ open: { track, ...size } }, FRAME_MS);
        const reply = await thread.ask({ frame: 0 }, FRAME_MS);
        if (!('pixels' in reply)) {
          throw new Error('problem' in reply ? reply.problem : '线程的回答不对');
        }
        drawn.push(reply.pixels);
      }
      return drawn;
    } finally {
      await thread.stop();
    }
  });
}

/**
 * 一张一张地画，按先后给出 RGBA。threads 是用几个线程一起画。调用的人不要了就停下，不会一直画完。这个不排队，后台画
 * 视频时用。
 */
export async function* drawFrames(
  track: Uint8Array,
  size: { width: number; height: number },
  frames: readonly Shown[],
  {
    threads = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
    signal,
  }: { threads?: number; signal?: AbortSignal | undefined } = {},
): AsyncGenerator<Uint8Array> {
  const team = Array.from({ length: Math.min(threads, frames.length) }, () => start(signal));
  const pending: Promise<Reply>[] = [];
  try {
    for (const reply of await Promise.all(
      team.map((one) => one.ask({ open: { track, ...size } }, FRAME_MS)),
    )) {
      if ('problem' in reply) throw new Error(reply.problem);
    }
    const last = team.map(() => Promise.resolve() as Promise<unknown>);
    const request = (index: number) => {
      const shown = frames[index];
      const who = index % team.length;
      const thread = team[who];
      if (!shown || !thread) return;
      const reply = (last[who] ?? Promise.resolve()).then(() => thread.ask(shown, FRAME_MS));
      // 出错时由轮到它的那一次报。
      reply.catch(() => {});
      last[who] = reply;
      pending.push(reply);
    };
    for (let index = 0; index < team.length; index += 1) request(index);
    for (let index = 0; index < frames.length; index += 1) {
      const reply = await pending.shift();
      request(index + team.length);
      if (!reply || !('pixels' in reply)) {
        throw new Error(reply && 'problem' in reply ? reply.problem : '线程的回答不对');
      }
      yield reply.pixels;
    }
  } finally {
    await Promise.all(team.map((one) => one.stop()));
  }
}
