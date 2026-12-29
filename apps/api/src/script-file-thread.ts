import { Worker } from 'node:worker_threads';
import { type ScriptFile, ScriptFileError } from './script-files.ts';

/**
 * 在单独的线程里读上传的剧本。解析时不会让出，再小的文件也可能要算很久，放在接口服务自己的线程里
 * 就挡住所有人的请求。超过时间或内存就结束那个线程，不用猜每一种写法的上限。
 */

/** 60 集的 docx 不到 1 秒。 */
const TIMEOUT_MS = 5000;
const MEMORY_MAX_MB = 256;
/** 同时读几个，其余的排队，免得一次上传很多个占满处理器。 */
const THREADS_MAX = 2;

/** 线程的回答。 */
export type ScriptFileReply = { file: ScriptFile } | { problem: string };
export interface ScriptFileRequest {
  bytes: Uint8Array;
  fileName: string;
}

/** 最多排几个。每个排队的都占着整个文件的内存，后面的也要等很久，不如请人过一会儿再来。 */
export const QUEUE_MAX = 10;

/** 排队的太多，没有读。 */
export class TooBusyError extends Error {}

let running = 0;
const queue = new Set<() => void>();

/** 等一个名额。名额直接交给排在最前面的，所以被叫醒时不用再核对。 */
async function takeTurn(signal: AbortSignal | undefined): Promise<void> {
  if (running < THREADS_MAX) {
    running += 1;
    return;
  }
  if (queue.size >= QUEUE_MAX) throw new TooBusyError('排队的太多');
  await new Promise<void>((resolve, reject) => {
    const leave = () => {
      queue.delete(start);
      reject(signal?.reason);
    };
    const start = () => {
      signal?.removeEventListener('abort', leave);
      resolve();
    };
    queue.add(start);
    // 对方已经断开，不再排队，马上放开文件占的内存。
    signal?.addEventListener('abort', leave, { once: true });
  });
}
function passTurn() {
  const [next] = queue;
  if (!next) {
    running -= 1;
    return;
  }
  queue.delete(next);
  next();
}

/** signal：对方断开时中断，不再占着名额。 */
export async function readUploadedScript(
  bytes: Buffer,
  fileName: string,
  { timeoutMs = TIMEOUT_MS, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ScriptFile> {
  signal?.throwIfAborted();
  await takeTurn(signal);
  try {
    const reply = await run({ bytes, fileName }, timeoutMs, signal);
    if ('problem' in reply) throw new ScriptFileError(reply.problem);
    return reply.file;
  } finally {
    passTurn();
  }
}

const TOO_COMPLEX = '这个文件的格式太复杂，读不完。请把文字复制出来，直接粘贴导入';

async function run(
  request: ScriptFileRequest,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<ScriptFileReply> {
  const worker = new Worker(new URL('./script-file-worker.ts', import.meta.url), {
    workerData: request,
    // 里面处理的是外面来的内容，用不到主密钥和数据库密码。
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_MAX_MB },
  });
  let timer: NodeJS.Timeout | undefined;
  let leave = () => {};
  try {
    return await new Promise<ScriptFileReply>((resolve, reject) => {
      leave = () => reject(signal?.reason);
      signal?.addEventListener('abort', leave, { once: true });
      timer = setTimeout(() => resolve({ problem: TOO_COMPLEX }), timeoutMs);
      worker.once('message', resolve);
      worker.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') resolve({ problem: TOO_COMPLEX });
        else reject(error);
      });
      worker.once('exit', () => reject(new Error('读剧本的线程没有给出结果就结束了')));
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', leave);
    await worker.terminate();
  }
}
