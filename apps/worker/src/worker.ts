import { setTimeout as sleep } from 'node:timers/promises';
import { transitions } from '@green-fruit/jobs';
import type pg from 'pg';
import { type Context, type JobRow, messageOf } from './context.ts';
import { synthesize } from './speech.ts';
import { downloadVideo, pollVideo, submitVideo } from './video.ts';

/** 任意一个固定的数，所有后台任务进程用同一个。 */
const LOCK_KEY = 4_100_001;
/** 同时准备和提交的任务。MiniMax 允许更多，一个人用不需要。 */
const MAX_SUBMISSIONS = 4;
const LOCK_RETRY_MS = 1000;

/**
 * 不断处理任务，直到 stop。同一时间只有拿到锁的进程在工作，所以不会有两个进程提交同一个任务，
 * 启动时看到的“提交中”也一定是上次中断留下的。进程死掉时，数据库会自动放开锁。
 */
export async function runWorker(
  context: Omit<Context, 'signal'>,
  pool: pg.Pool,
  stop: AbortSignal,
  /** 隔多久看一次有没有要处理的任务。 */
  tickMs: number,
): Promise<void> {
  let waiting = false;
  while (!stop.aborted) {
    const lock = await acquireLock(pool).catch((error) => {
      console.error('数据库暂时不可用', messageOf(error));
      return null;
    });
    if (!lock) {
      if (!waiting) console.log('还不能处理任务：数据库不可用，或者另一个后台任务进程正在运行');
      waiting = true;
      await sleep(LOCK_RETRY_MS, undefined, { signal: stop }).catch(() => {});
      continue;
    }
    waiting = false;
    const signal = AbortSignal.any([stop, lock.lost]);
    try {
      const interrupted = await transitions.recoverInterrupted(context.db);
      if (interrupted > 0) console.log(`${interrupted} 个任务上次在提交途中中断，已标为状态不明`);
      console.log('开始处理任务');
      await processJobs({ ...context, signal }, tickMs);
    } catch (error) {
      console.error('处理任务时出错，稍后重新开始', messageOf(error));
      await sleep(LOCK_RETRY_MS, undefined, { signal: stop }).catch(() => {});
    } finally {
      lock.release();
    }
  }
}

/** 直到 signal 中断。返回前等手上的任务都告一段落，包括已经发给厂商、还没有回答的。 */
async function processJobs(context: Context, tickMs: number): Promise<void> {
  const { signal } = context;
  const running = new Map<string, Promise<void>>();
  let submissions = 0;

  const start = (job: JobRow) => {
    const submitting = job.status === 'queued';
    if (submitting) submissions += 1;
    const work = handle(context, job)
      .catch((error) => {
        if (!signal.aborted) console.error(`任务 ${job.id} 出错，稍后再试`, messageOf(error));
      })
      .finally(() => {
        if (submitting) submissions -= 1;
        running.delete(job.id);
      });
    running.set(job.id, work);
  };

  try {
    while (!signal.aborted) {
      try {
        for (const job of await findDue(context, 'started', 50)) {
          if (!running.has(job.id)) start(job);
        }
        for (const job of await findDue(context, 'queued', MAX_SUBMISSIONS * 2)) {
          if (submissions >= MAX_SUBMISSIONS) break;
          if (!running.has(job.id)) start(job);
        }
      } catch (error) {
        console.error('读取任务失败，稍后再试', messageOf(error));
      }
      await sleep(tickMs, undefined, { signal }).catch(() => {});
    }
  } finally {
    await Promise.all(running.values());
  }
}

function findDue({ db }: Context, which: 'queued' | 'started', limit: number): Promise<JobRow[]> {
  return db
    .selectFrom('jobs')
    .selectAll()
    .where('status', 'in', which === 'queued' ? ['queued'] : ['submitted', 'downloading'])
    .where('next_attempt_at', '<=', (eb) => eb.fn<Date>('now'))
    .orderBy('next_attempt_at')
    .orderBy('id')
    .limit(limit)
    .execute();
}

function handle(context: Context, job: JobRow): Promise<void> {
  if (job.status === 'queued') {
    return job.kind === 'video' ? submitVideo(context, job) : synthesize(context, job);
  }
  return job.status === 'submitted' ? pollVideo(context, job) : downloadVideo(context, job);
}

/** 锁跟着这一条数据库连接。连接断了锁就没了，lost 会中断，要重新拿。 */
async function acquireLock(pool: pg.Pool) {
  const client = await pool.connect();
  const lost = new AbortController();
  const onLost = () => lost.abort();
  client.on('error', onLost);
  client.on('end', onLost);
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock($1) as locked',
      [LOCK_KEY],
    );
    if (rows[0]?.locked) {
      // 关掉连接，锁也随之放开。
      return { lost: lost.signal, release: () => client.release(true) };
    }
  } catch (error) {
    client.release(true);
    throw error;
  }
  client.removeListener('error', onLost);
  client.removeListener('end', onLost);
  client.release();
  return null;
}
