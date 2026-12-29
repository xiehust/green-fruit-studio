import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { FULL_DISK_BYTES, freeBytes } from './files.ts';
import { lastLines, readFrom, sizeOf } from './logs.ts';
import { messageOf } from './problem.ts';
import { startTimeOf } from './processes.ts';
import { PART_LABELS, type PartName, type PartState } from './state.ts';

/** 好好地运行了这么久之后才退出的，不算连着失败。 */
const STABLE_MS = 60_000;
/** 连着这么多次起不来，就不再试。 */
export const FAILURES_MAX = 5;
const RETRY_MS = 500;
/** 已经放弃、但别的进程还等着它时，隔多久再试一次。 */
const LAST_RESORT_MS = 15_000;

interface PartOptions {
  name: PartName;
  log: string;
  /** 启动进程。在它之前要等的，例如数据库，也在这里等；等的时候 signal 中断了就返回 null，不用启动了。 */
  launch(signal: AbortSignal): Promise<ChildProcess | null>;
  /** 等它真的能用。它先退出时直接返回就行，会当成没有起来。 */
  waitUntilReady(child: ChildProcess): Promise<void>;
  onChange(): void;
  /** 连着失败，不再试了。reason 是给人看的原因。 */
  onGiveUp(reason: string): void;
}

/** 看着一个进程：自己退出了就再启动，连着失败就放弃。 */
export class Part {
  readonly name: PartName;
  state: PartState | null = null;
  #options: PartOptions;
  #child: ChildProcess | null = null;
  #wanted = false;
  #failures = 0;
  #restarts = 0;
  #ready = Promise.withResolvers<void>();
  #isReady = false;
  #woken = new AbortController();
  #finished: Promise<void> = Promise.resolve();

  constructor(options: PartOptions) {
    this.name = options.name;
    this.#options = options;
  }

  start(): void {
    this.#wanted = true;
    this.#finished = this.#keepRunning();
  }

  get isReady(): boolean {
    return this.#isReady;
  }

  /** 能用时返回，中途退出过就等下一次好。 */
  whenReady(): Promise<void> {
    return this.#ready.promise;
  }

  /**
   * 停下，真的退出了才返回。killAfterMs 之后还没有退出就强行结束；不写就一直等，后台任务进程可能正在等
   * 供应商回答一份已经花了钱的请求。
   */
  async stop(signal: NodeJS.Signals, killAfterMs?: number): Promise<void> {
    this.#wanted = false;
    this.#woken.abort();
    const child = this.#child;
    child?.kill(signal);
    const timer = killAfterMs ? setTimeout(() => child?.kill('SIGKILL'), killAfterMs) : undefined;
    await this.#finished;
    clearTimeout(timer);
  }

  async #keepRunning(): Promise<void> {
    while (this.#wanted) {
      const { log, onChange, onGiveUp } = this.#options;
      const logFrom = sizeOf(log);
      const { usedFor, how } = await this.#runOnce();
      if (this.#isReady) {
        this.#isReady = false;
        this.#ready = Promise.withResolvers();
      }
      this.state = null;
      onChange();
      if (!this.#wanted) return;

      this.#restarts += 1;
      this.#failures = usedFor > STABLE_MS ? 1 : this.#failures + 1;
      const label = PART_LABELS[this.name];
      const reason = isDiskFull(log) ? DISK_FULL : explain(readFrom(log, logFrom), how);
      console.log(`${label}自己退出了（${how}），第 ${this.#failures} 次。${reason}`);
      if (this.#failures === FAILURES_MAX) onGiveUp(reason);
      const wait =
        this.#failures >= FAILURES_MAX ? LAST_RESORT_MS : RETRY_MS * 2 ** (this.#failures - 1);
      await sleep(wait, undefined, { signal: this.#woken.signal }).catch(() => {});
    }
  }

  /** 启动一次，直到它退出。 */
  async #runOnce(): Promise<{ usedFor: number; how: string }> {
    const { launch, waitUntilReady, onChange } = this.#options;
    let child: ChildProcess | null;
    try {
      child = await launch(this.#woken.signal);
    } catch (error) {
      return { usedFor: 0, how: messageOf(error) };
    }
    if (!child) return { usedFor: 0, how: '不用启动了' };
    const exited = once(child, 'exit').then(
      ([code, signal]: (number | string | null)[]) =>
        signal ? `被 ${signal} 结束` : `退出码 ${code}`,
      messageOf,
    );
    this.#child = child;
    // 等着启动的时候已经要求停下了，当时还没有进程可以通知。
    if (!this.#wanted) child.kill(this.name === 'database' ? 'SIGINT' : 'SIGTERM');
    if (child.pid) {
      this.state = {
        pid: child.pid,
        identity: await startTimeOf(child.pid),
        since: new Date().toISOString(),
        restarts: this.#restarts,
      };
      onChange();
    }
    let readyAt: number | null = null;
    waitUntilReady(child).then(
      () => {
        if (this.#child !== child || child.exitCode !== null || child.signalCode !== null) return;
        readyAt = Date.now();
        this.#isReady = true;
        this.#ready.resolve();
        onChange();
      },
      (error) => {
        console.log(`${PART_LABELS[this.name]}一直没有准备好：${messageOf(error)}`);
        child.kill('SIGKILL');
      },
    );
    const how = await exited;
    this.#child = null;
    return { usedFor: readyAt === null ? 0 : Date.now() - readyAt, how };
  }
}

const DISK_FULL = '磁盘满了。请腾出一些空间，再执行 gfs start';
/** 磁盘满的时候，日志常常也写不进去，所以要直接看还剩多少。 */
const isDiskFull = (path: string) => {
  try {
    return freeBytes(dirname(path)) < FULL_DISK_BYTES / 4;
  } catch {
    // 日志目录刚好被删掉了。不能因为这个让管理进程自己也退出。
    return false;
  }
};

/** 从日志里认出常见的原因，认不出就给最后几行。 */
export function explain(log: string, how: string): string {
  if (/No space left on device|ENOSPC|EDQUOT/i.test(log)) return DISK_FULL;
  if (/EADDRINUSE/.test(log)) return '网页的端口被别的程序占住了。再执行一次 gfs start 会换一个';
  if (/pre-existing shared memory block/.test(log)) {
    return '上一次的数据库进程还没有全部结束。等一会儿再执行 gfs start';
  }
  if (/找不到 FFmpeg/.test(log)) {
    return '找不到 FFmpeg，可能被卸载或挪走了。执行 gfs setup 会重新找，或者下载一份';
  }
  // 程序自己说的原因，后面跟着的一长串是给写程序的人看的。
  const said = [...log.matchAll(/^\s*(?:\w*Error|Problem)(?: \[\w+\])?: (.+)$/gm)].at(-1)?.[1];
  if (said) return `原因是：${said}`;
  const lines = lastLines(log, 3);
  return lines ? `最后的日志是：${lines}` : how;
}
