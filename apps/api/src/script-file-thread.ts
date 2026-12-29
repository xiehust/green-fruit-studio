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

let running = 0;
const queue: (() => void)[] = [];

export async function readUploadedScript(
  bytes: Buffer,
  fileName: string,
  { timeoutMs = TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<ScriptFile> {
  // 名额直接交给排在最前面的，所以被叫醒时不用再核对。
  if (running < THREADS_MAX) running += 1;
  else await new Promise<void>((resolve) => queue.push(resolve));
  try {
    const reply = await run({ bytes, fileName }, timeoutMs);
    if ('problem' in reply) throw new ScriptFileError(reply.problem);
    return reply.file;
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}

const TOO_COMPLEX = '这个文件的格式太复杂，读不完。请把文字复制出来，直接粘贴导入';

async function run(request: ScriptFileRequest, timeoutMs: number): Promise<ScriptFileReply> {
  const worker = new Worker(new URL('./script-file-worker.ts', import.meta.url), {
    workerData: request,
    // 里面处理的是外面来的内容，用不到主密钥和数据库密码。
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_MAX_MB },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<ScriptFileReply>((resolve, reject) => {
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
    await worker.terminate();
  }
}
