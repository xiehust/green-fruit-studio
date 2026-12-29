/** 最多同时做几件事，其余的排队。排队时中断就不再等。 */
export function limitConcurrency(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    if (running < max) running += 1;
    else {
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener('abort', stop);
          resolve();
        };
        const stop = () => {
          waiting.splice(waiting.indexOf(start), 1);
          reject(signal.reason);
        };
        waiting.push(start);
        signal.addEventListener('abort', stop, { once: true });
      });
    }
    try {
      return await run();
    } finally {
      // 有人在等时，名额直接让给他。
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
