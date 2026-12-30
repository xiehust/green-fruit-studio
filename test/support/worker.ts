import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Job, JobStatus } from '@green-fruit/shared';
import { expect } from 'vitest';
import { postgresEnv } from './postgres.ts';
import type { Studio } from './studio.ts';

/** 用真实的命令启动后台任务进程，和接口服务用同一个数据库和媒体目录。 */
export async function startWorker(
  studio: Studio,
  { stepMs = 100, env = {} }: { stepMs?: number; env?: Record<string, string> } = {},
) {
  const child = spawn(process.execPath, ['apps/worker/src/main.ts'], {
    env: {
      PATH: process.env.PATH,
      ...postgresEnv(studio.connection),
      MEDIA_DIR: studio.mediaDirectory,
      SIMULATED_STEP_MS: String(stepMs),
      ...env,
    },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk;
    });
  }
  const exited = once(child, 'close');
  /** 像断电一样立即停止，来不及做任何收尾。 */
  async function kill() {
    child.kill('SIGKILL');
    await exited;
  }
  async function stop() {
    child.kill('SIGTERM');
    return exited;
  }
  const printed = (text: string) => expect.poll(() => output, { timeout: 15_000 }).toContain(text);
  await printed('后台任务进程已启动');
  return { kill, stop, printed, output: () => output };
}
export type Worker = Awaited<ReturnType<typeof startWorker>>;

/** 等到任务变成想要的状态。先到了别的最终状态就立即失败，并说明原因。 */
export async function waitForJob(
  readJob: (id: string) => Promise<Job>,
  id: string,
  wanted: JobStatus,
  timeoutMs = 20_000,
): Promise<Job> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const job = await readJob(id);
    if (job.status === wanted) return job;
    const ended = ['succeeded', 'failed', 'cancelled', 'download_failed', 'unknown'];
    if (ended.includes(job.status) || Date.now() > deadline) {
      const steps = job.events.map((event) => event.message).join(' → ');
      throw new Error(`任务没有变成 ${wanted}，现在是 ${job.status}：${steps} ${job.problem}`);
    }
    await sleep(30);
  }
}
