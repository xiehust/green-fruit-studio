import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TimeSpan } from '@green-fruit/shared';
import { passedEnv } from './audio-video.ts';
import { EAR_MODELS } from './ear-models.ts';

/*
 * 听写一段声音，量它和标准音有多像，见 ADR 0031。都在这台电脑上算，不联网。模型文件由安装包下载；从代码启动时，用
 * SPEECH_MODELS_DIR 写明放在哪里，没有就不核对。
 */

export interface HeardWord {
  text: string;
  /** 从声音的开头算起，这个字几时说。 */
  atMs: number;
}
export interface ListenRequest {
  path: string;
  /** 标准音的文件。 */
  reference: string;
  /** 这个人说话的几段，只拿它们比。 */
  spans: readonly TimeSpan[];
}
export interface Heard {
  words: HeardWord[];
  /** -1 到 1，越大越像。说得太短、量不准时为 null。 */
  alike: number | null;
}
/** 听一条声音。做不成时抛出。 */
export type Ears = (request: ListenRequest, signal?: AbortSignal) => Promise<Heard>;

/** 打开模型和听一段一共一两秒，机器忙的时候也不会超过这么久。 */
const TIMEOUT_MS = 2 * 60 * 1000;

/**
 * 现在能不能听。文件每次现看：下载是在旁边做的，做好了不用重新启动。没有装全时是 null。
 */
export function openEars(directory = process.env.SPEECH_MODELS_DIR): Ears | null {
  if (!directory) return null;
  if (!Object.values(EAR_MODELS).every((name) => existsSync(join(directory, name)))) return null;
  return (request, signal) =>
    new Promise((resolve, reject) => {
      const child = fileURLToPath(new URL('./ears-child.ts', import.meta.url));
      execFile(
        process.execPath,
        [child, '--models', directory, '--ask', JSON.stringify(request)],
        { timeout: TIMEOUT_MS, env: passedEnv(), ...(signal ? { signal } : {}) },
        (error, stdout, stderr) => {
          if (!error) return resolve(JSON.parse(stdout) as Heard);
          reject(new Error(`听写没有做成：${stderr.trim().slice(-300)}`, { cause: error }));
        },
      );
    });
}
