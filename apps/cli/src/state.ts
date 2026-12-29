import { existsSync } from 'node:fs';
import { z } from 'zod';
import { overwriteFile, readIfExists, replaceFile } from './files.ts';
import type { Home } from './home.ts';

export const PART_NAMES = ['database', 'api', 'worker'] as const;
export type PartName = (typeof PART_NAMES)[number];
export const PART_LABELS: Record<PartName, string> = {
  database: '数据库',
  api: '网页服务',
  worker: '后台任务',
};

const partSchema = z.object({
  pid: z.number(),
  /** 进程的开始时间，和编号一起才认得出是不是同一个进程。 */
  identity: z.string().nullable(),
  since: z.string(),
  /** 自己退出、又被拉起来了几次。 */
  restarts: z.number(),
});
export type PartState = z.infer<typeof partSchema>;

const stateSchema = z.object({
  status: z.enum(['starting', 'running', 'stopping', 'stopped', 'failed']),
  version: z.string(),
  /** 管理进程的编号。 */
  pid: z.number(),
  startedAt: z.string(),
  port: z.number().nullable(),
  /** 端口和上次不一样时，写明为什么。 */
  portNote: z.string().nullable(),
  /** 正在等什么，所以还没有启动好。 */
  waiting: z.string().nullish(),
  parts: z.partialRecord(z.enum(PART_NAMES), partSchema),
  /** 停下的原因：哪一个，为什么。 */
  problem: z.object({ part: z.enum(PART_NAMES).nullable(), reason: z.string() }).nullable(),
});
export type State = z.infer<typeof stateSchema>;

/** 管理进程写下的状态。没有启动过，或者内容坏了，都是 null。 */
export function readState(home: Home): State | null {
  try {
    return stateSchema.parse(JSON.parse(readIfExists(home.state) ?? ''));
  } catch {
    return null;
  }
}

/** 磁盘满了也要尽量记下来，不然 status 说不出是为什么停的。 */
export function writeState(home: Home, state: State): void {
  const content = `${JSON.stringify(state, null, 1)}\n`;
  try {
    replaceFile(home.state, content);
  } catch (error) {
    if (!existsSync(home.state)) throw error;
    overwriteFile(home.state, content);
  }
}
