import { parentPort, workerData } from 'node:worker_threads';
import type { ScriptFileReply, ScriptFileRequest } from './script-file-thread.ts';
import { readScriptFile, ScriptFileError } from './script-files.ts';

/** 由 script-file-thread.ts 启动，读完一个文件就结束。 */
const { bytes, fileName } = workerData as ScriptFileRequest;
const reply: ScriptFileReply = await readScriptFile(Buffer.from(bytes), fileName).then(
  (file) => ({ file }),
  (error) => {
    if (error instanceof ScriptFileError) return { problem: error.message };
    throw error;
  },
);
parentPort?.postMessage(reply);
