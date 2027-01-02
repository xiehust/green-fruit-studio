import { setTimeout as sleep } from 'node:timers/promises';
import { findHeldToAsk, readHeldReasons } from '@green-fruit/api/held';
import { recoverInterrupted, transitions, WORKER_LOCK } from '@green-fruit/jobs';
import { TextModelError, type VideoVendor } from '@green-fruit/models';
import { isMusicJob, type JobKind } from '@green-fruit/shared';
import type pg from 'pg';
import { splitScript } from './breakdown.ts';
import { type Context, findRemoved, type JobRow, messageOf } from './context.ts';
import { createExporter } from './exports.ts';
import { generateImage, resumeImage } from './images.ts';
import { makeMusic, resumeMusic } from './music.ts';
import { createPrevizVideos } from './previzes.ts';
import { backoff } from './results.ts';
import { createSoundFiller } from './sound-filler.ts';
import { resumeSpeech, synthesize } from './speech.ts';
import { pickVendor } from './vendors.ts';
import { downloadVideo, pollVideo, postponeQuery, submitVideo, waitForMachine } from './video.ts';
import { createVoiceChecks } from './voices.ts';

/**
 * 同时准备和提交几个任务。MiniMax 允许更多，一个人用不需要。拆剧本要一两分钟才有回答，所以另外给
 * 名额，否则一次拆很多集会挡住视频和配音；图片一张要半分钟左右，也一样。
 */
const LANES: readonly { kinds: JobKind[]; max: number }[] = [
  { kinds: ['video', 'speech', 'voice_sample', 'sound'], max: 4 },
  { kinds: ['image'], max: 4 },
  { kinds: ['breakdown', 'image_prompt'], max: 4 },
  // 做音乐的机器一次只做一件。两个服务在两台机器上，所以分开；排着的写成“排队中”，不写成正在做。
  { kinds: ['song', 'song_parts'], max: 1 },
  { kinds: ['score'], max: 1 },
];
const LOCK_RETRY_MS = 1000;
/** 供应商现在不能用时，隔多久再看一次。 */
const REFUSED_RETRY_MS = 60_000;
/** 自己部署的，隔几个 retryMs 再看，平常是 20 秒。 */
const MACHINE_REFUSED_RETRIES = 10;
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
  const voiceChecks = createVoiceChecks(context);
  const exporter = createExporter(context);
  const previzVideos = createPrevizVideos(context);
  const soundFiller = createSoundFiller(context);

  const start = (job: JobRow) => {
    const submitting = isToSubmit(job);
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
          for (const job of await readDue({ toSubmit: kinds }, max * 2)) {
            if ((submissions[lane] ?? 0) >= max) break;
            start(job);
          }
        }
        if (Date.now() >= recoverAt) {
          recoverAt = Date.now() + RECOVER_INTERVAL_MS;
          await recoverInterrupted(context.db, new Set(running.keys()));
          await askAboutHeld(context);
        }
        voiceChecks.next();
        exporter.next();
        previzVideos.next();
        soundFiller.next();
      } catch (error) {
        console.error('读取任务失败，稍后再试', messageOf(error));
      }
      await sleep(tickMs, undefined, { signal }).catch(() => {});
    }
  } finally {
    await Promise.all([
      ...running.values(),
      ...[voiceChecks, exporter, previzVideos, soundFiller].map((one) => one.finished()),
    ]);
  }
}

/** 已经提交的，或者这几类里等着提交的。 */
function findDue(
  { db }: Context,
  which: 'started' | { toSubmit: JobKind[] },
  limit: number,
): Promise<JobRow[]> {
  const query = db.selectFrom('jobs').selectAll();
  const wanted =
    which === 'started'
      ? query.where('status', 'in', ['submitted', 'downloading'])
      : query.where('kind', 'in', which.toSubmit).where((eb) =>
          eb.or([
            eb.and([
              eb('status', '=', 'queued'),
              eb('confirm_reasons', 'is', null),
              // 归档的作品，还没交出去的先不交，取回来再说。
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('works')
                    .select('works.id')
                    .whereRef('works.id', '=', 'jobs.work_id')
                    .where('works.archived_at', 'is not', null),
                ),
              ),
              // 等着提示词整理好的图片还不能开始。
              eb.or([eb('prompt_job_id', 'is', null), eb('final_input', 'is not', null)]),
            ]),
            // 上一次没有收到回答，但供应商保证重复提交只算一次，还能放心再交。
            eb.and([
              eb('status', '=', 'submitting'),
              eb('resubmit_until', '>', eb.fn<Date>('now')),
            ]),
          ]),
        );
  return wanted
    .where('next_attempt_at', '<=', (eb) => eb.fn<Date>('now'))
    .orderBy('next_attempt_at')
    .orderBy('id')
    .limit(limit)
    .execute();
}

/** 等着提交，包括要再交一次的。 */
const isToSubmit = ({ status }: JobRow) => status === 'queued' || status === 'submitting';

async function handle(context: Context, job: JobRow): Promise<void> {
  if (job.kind === 'image' && job.status === 'queued') {
    const removed = await findRemoved(context, job);
    if (removed) {
      await transitions.fail(context.db, job, removed);
      return;
    }
  }
  // 以前出图要先请语言模型整理英文。更新的时候还排着的不再整理，等着它的图一起结束。
  if (job.kind === 'image_prompt') {
    await transitions.fail(context.db, job, '出图不用再整理英文了，请重新出图。没有提交');
    return;
  }
  if (job.kind === 'breakdown') {
    const model = await context.openTextModel(job).catch((error) => {
      if (error instanceof TextModelError) return error;
      throw error;
    });
    if (!(model instanceof TextModelError)) {
      return splitScript(context, job, model);
    }
    await transitions.fail(context.db, job, `${model.hint}。没有提交`);
    return;
  }
  if (job.kind === 'speech' || job.kind === 'voice_sample') {
    // 声音已经拿到的，不用再连供应商，密钥删了也能保存好。
    if (job.status !== 'queued') return resumeSpeech(context, job);
    const opened = await context.openSpeech(job);
    // 打开的是哪一家由音色决定，模型还要再对一遍：价格是按任务上写的那个模型报的。
    const vendor = 'problem' in opened ? opened : pickVendor([opened], job);
    return 'problem' in vendor
      ? refuse(context, job, vendor.problem)
      : synthesize(context, job, vendor);
  }
  if (job.kind === 'image') {
    if (job.status !== 'queued') return resumeImage(context, job);
    if (await isHeldBack(context, job)) return;
    const vendor = await context.openImage(job);
    return 'problem' in vendor
      ? refuse(context, job, vendor.problem)
      : generateImage(context, job, vendor);
  }
  if (isMusicJob(job.kind)) {
    if (job.status !== 'queued') return resumeMusic(context, job);
    if (await isHeldBack(context, job)) return;
    const vendor = await context.openMusic(job);
    return 'problem' in vendor
      ? refuse(context, job, vendor.problem)
      : makeMusic(context, job, vendor);
  }
  const vendor = await context.openVideo(job);
  if ('problem' in vendor) return refuse(context, job, vendor.problem, vendor.giveUpAfterMs);
  if (isToSubmit(job) && (await isHeldBack(context, job))) return;
  if (isToSubmit(job)) return submitVideo(context, job, vendor);
  return job.status === 'submitted'
    ? pollVideo(context, job, vendor)
    : downloadVideo(context, job, vendor);
}

/**
 * 停下之后变了的，马上标出来，首页才会提醒。不能等轮到它再交的时候：一直没有充值时，前面的每试一次，后面的
 * 就再推迟一次，可能很久都轮不到。
 */
async function askAboutHeld({ db }: Context) {
  for (const { job, reasons } of await findHeldToAsk(db)) {
    await transitions.askToConfirm(db, job, reasons);
  }
}

/**
 * 还在排队、但不该再交的：人已经要取消的，直接取消；余额不足停下之后又变了的，等人确认。返回 true 表示
 * 这次不交。图片只会遇到前一种，余额不足只停视频（holdQueue）。
 */
async function isHeldBack({ db }: Context, job: JobRow): Promise<boolean> {
  if (job.status !== 'queued') return false;
  if (job.cancel_requested_at) {
    await transitions.cancelUnsent(db, job.id);
    return true;
  }
  // 确认过的不再核对别的，只是镜头在轮到之前删掉了的不能交，做出来也没有地方能选用。
  if (!job.paused_at && !job.confirmed_key) return false;
  const reasons = await readHeldReasons(db, job);
  if (reasons.length === 0) return false;
  await transitions.askToConfirm(db, job, reasons);
  return true;
}

/**
 * 任务自己的供应商现在不能用，例如密钥已经删掉。还没有提交的直接结束，已经提交的过一会儿再看，
 * 重新填好密钥就能接着来。
 */
async function refuse(
  context: Context,
  job: JobRow,
  problem: string,
  giveUpAfterMs?: VideoVendor['giveUpAfterMs'],
) {
  if (job.status === 'queued') {
    await transitions.fail(context.db, job, `${problem}，没有提交`);
    return;
  }
  // 上一次没有收到回答，现在又不能再交了。
  if (job.status === 'submitting') {
    await transitions.markUnknown(context.db, job.id, problem);
    return;
  }
  const what = `${problem}，暂时不能继续`;
  if (giveUpAfterMs) {
    // 有时限，所以看得勤一些，免得过了很久才停下。
    const delayMs = context.retryMs * MACHINE_REFUSED_RETRIES;
    await waitForMachine(
      context,
      job,
      { giveUpAfterMs },
      { stall: 'error', problem: what, delayMs },
    );
    return;
  }
  await postponeQuery(context, job, what, REFUSED_RETRY_MS);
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
