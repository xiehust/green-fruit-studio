import { setTimeout as sleep } from 'node:timers/promises';
import { recoverInterrupted, transitions, WORKER_LOCK } from '@green-fruit/jobs';
import { TextModelError, type VendorIdentity } from '@green-fruit/models';
import type { JobKind } from '@green-fruit/shared';
import type pg from 'pg';
import { splitScript } from './breakdown.ts';
import { type Context, type JobRow, messageOf } from './context.ts';
import { backoff } from './results.ts';
import { resumeSpeech, synthesize } from './speech.ts';
import { downloadVideo, pollVideo, submitVideo } from './video.ts';

/**
 * 同时准备和提交几个任务。MiniMax 允许更多，一个人用不需要。拆剧本要一两分钟才有回答，所以另外给
 * 名额，否则一次拆很多集会挡住视频和配音。
 */
const LANES: readonly { kinds: JobKind[]; max: number }[] = [
  { kinds: ['video', 'speech'], max: 4 },
  { kinds: ['breakdown'], max: 4 },
];
const LOCK_RETRY_MS = 1000;
/** 隔多久找一次没有人在处理的“提交中”。 */
const RECOVER_INTERVAL_MS = 5000;
/** 比这更早的临时目录，都是进程被强行结束时留下的。 */
const TEMPORARY_AGE_MS = 60 * 60 * 1000;

/** 正在等供应商回答的提交有几个。停止时要等它们，也要告诉用户还在等什么。 */
export interface Waiting {
  count: number;
}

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
  waitingForVendor: Waiting = { count: 0 },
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
      const interrupted = await recoverInterrupted(context.db);
      if (interrupted > 0) console.log(`${interrupted} 个任务上次在提交途中中断，已标出来等人处理`);
      console.log('开始处理任务');
      await context.media.clearTemporary(new Date(Date.now() - TEMPORARY_AGE_MS));
      await processJobs({ ...context, signal }, tickMs, waitingForVendor);
    } catch (error) {
      console.error('处理任务时出错，稍后重新开始', messageOf(error));
      await sleep(LOCK_RETRY_MS, undefined, { signal: stop }).catch(() => {});
    } finally {
      lock.release();
    }
  }
}

/** 直到 signal 中断。返回前等手上的任务都告一段落，包括已经发给供应商、还没有回答的。 */
async function processJobs(context: Context, tickMs: number, waiting: Waiting): Promise<void> {
  const { signal } = context;
  const running = new Map<string, Promise<void>>();
  /** 每一类正在提交的有几个。 */
  const submissions = LANES.map(() => 0);
  /** 读取任务的时候刚好处理完的。读到的可能是处理之前的样子，这一轮先跳过。 */
  const justFinished = new Set<string>();
  let recoverAt = Date.now() + RECOVER_INTERVAL_MS;

  const start = (job: JobRow) => {
    const submitting = job.status === 'queued';
    const count = (change: 1 | -1) => {
      if (!submitting) return;
      const lane = LANES.findIndex(({ kinds }) => kinds.includes(job.kind));
      submissions[lane] = (submissions[lane] ?? 0) + change;
      waiting.count += change;
    };
    count(1);
    const work = handle(context, job)
      .catch(async (error) => {
        if (signal.aborted) return;
        console.error(`任务 ${job.id} 出错，稍后再试`, messageOf(error));
        // 还没有提交的下次重新来。已经提交的放慢，不要因为同一个错误不停地查。
        if (submitting) return;
        const problem = `处理时出错，会再试：${messageOf(error)}`;
        await transitions
          .postpone(context.db, job, problem, backoff(context, job.attempts))
          .catch(() => {});
      })
      .finally(() => {
        count(-1);
        running.delete(job.id);
        justFinished.add(job.id);
      });
    running.set(job.id, work);
  };

  const readDue = async (which: Parameters<typeof findDue>[1], limit: number) => {
    justFinished.clear();
    const jobs = await findDue(context, which, limit);
    return jobs.filter(({ id }) => !running.has(id) && !justFinished.has(id));
  };

  try {
    while (!signal.aborted) {
      try {
        for (const job of await readDue('started', 50)) start(job);
        for (const [lane, { kinds, max }] of LANES.entries()) {
          for (const job of await readDue({ queued: kinds }, max * 2)) {
            if ((submissions[lane] ?? 0) >= max) break;
            start(job);
          }
        }
        if (Date.now() >= recoverAt) {
          recoverAt = Date.now() + RECOVER_INTERVAL_MS;
          await recoverInterrupted(context.db, new Set(running.keys()));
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

/** 已经提交的，或者这几类里还在排队的。 */
function findDue(
  { db }: Context,
  which: 'started' | { queued: JobKind[] },
  limit: number,
): Promise<JobRow[]> {
  const query = db.selectFrom('jobs').selectAll();
  const wanted =
    which === 'started'
      ? query.where('status', 'in', ['submitted', 'downloading'])
      : query.where('status', '=', 'queued').where('kind', 'in', which.queued);
  return wanted
    .where('next_attempt_at', '<=', (eb) => eb.fn<Date>('now'))
    .orderBy('next_attempt_at')
    .orderBy('id')
    .limit(limit)
    .execute();
}

async function handle(context: Context, job: JobRow): Promise<void> {
  if (job.kind === 'breakdown') {
    const model = await context.openTextModel(job).catch((error) => {
      if (error instanceof TextModelError) return error;
      throw error;
    });
    if (!(model instanceof TextModelError)) return splitScript(context, job, model);
    await transitions.fail(context.db, job, `${model.hint}。没有提交`);
    return;
  }
  const vendor = context[job.kind];
  if (!isFor(vendor, job)) return refuse(context, job, vendor);
  if (job.status === 'queued') {
    return job.kind === 'video' ? submitVideo(context, job) : synthesize(context, job);
  }
  if (job.kind === 'speech') return resumeSpeech(context, job);
  return job.status === 'submitted' ? pollVideo(context, job) : downloadVideo(context, job);
}

const isFor = (vendor: VendorIdentity, job: JobRow) =>
  vendor.model === job.model && vendor.simulated === job.simulated;

/**
 * 任务是为别的模型提交的，例如接上真实模型之后，还有排队的模拟任务。不能发给现在的供应商：
 * 会真的花钱，却记成模拟。还没有提交的直接结束，已经提交的等接回原来的供应商。
 */
async function refuse({ db }: Context, job: JobRow, vendor: VendorIdentity) {
  const nameOf = ({ model, simulated }: VendorIdentity) => `${simulated ? '模拟 ' : ''}${model}`;
  const reason = `这个任务要用 ${nameOf(job)}，现在接的是 ${nameOf(vendor)}`;
  if (job.status === 'queued') {
    await transitions.fail(db, job, `${reason}，没有提交`);
    return;
  }
  await transitions.postpone(db, job, `${reason}，暂时不能继续`, 60_000);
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
      [WORKER_LOCK],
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
