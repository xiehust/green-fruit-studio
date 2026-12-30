import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { Camera } from './filming.ts';
import type { ShotSpan } from './vocabulary.ts';
import type { Made, Reply, Request } from './worker.ts';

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
const QUEUE_MAX = 10;

export class TooBusyError extends Error {}
/** 代码有问题，没有做成。message 直接给 agent 看。 */
export class PrevizCodeError extends Error {}

let running = 0;
const queue: (() => void)[] = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= RUNNING_MAX) {
    if (queue.length >= QUEUE_MAX) throw new TooBusyError('正在做的白模太多了，请过一会儿再试');
    // 名额直接交给排在最前面的。
    await new Promise<void>((resolve) => queue.push(resolve));
  } else running += 1;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}

function start() {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    // 里面跑的是外面来的代码，用不到主密钥和数据库密码。
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
  });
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
      const onExit = () => done(() => reject(new Error('画白模的线程没有给出结果就结束了')));
      const timer = setTimeout(
        () => done(() => resolve({ problem: '算了太久还没有完，已经停下。请写得简单一些' })),
        timeoutMs,
      );
      worker.on('message', onMessage).on('error', onError).on('exit', onExit);
      worker.postMessage(request);
    });
  return { ask, stop: () => worker.terminate() };
}

/** 跑一遍 agent 的代码，算好每一帧。代码有问题时抛出 PrevizCodeError。 */
export function makePreviz(
  code: string,
  { shots, aspect }: { shots: readonly ShotSpan[]; aspect: number },
): Promise<Made> {
  return inTurn(async () => {
    const thread = start();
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

export interface Shown {
  frame: number;
  /** 不写就从它自己的镜头看。 */
  camera?: Camera;
}
/**
 * 一张一张地画，按先后给出 RGBA。threads 是用几个线程一起画。调用的人不要了就停下，不会一直画完。
 */
export async function* drawFrames(
  track: Uint8Array,
  size: { width: number; height: number },
  frames: readonly Shown[],
  threads = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
): AsyncGenerator<Uint8Array> {
  const team = Array.from({ length: Math.min(threads, frames.length) }, start);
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
