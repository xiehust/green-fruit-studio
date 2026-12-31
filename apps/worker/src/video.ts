import { transitions } from '@green-fruit/jobs';
import { DURATION_TOLERANCE_MS } from '@green-fruit/media';
import {
  MachineOffError,
  type MaterialFile,
  modeOf,
  NeedsTopUpError,
  RateLimitedError,
  RejectedError,
  RetryLaterError,
  requestedUsage,
  type SoundInput,
  UnreachableError,
  type VideoInput,
  type VideoStatus,
  type VideoSubmission,
  type VideoUsage,
  type VideoVendor,
  videoModelOf,
} from '@green-fruit/models';
import type { Stall } from '@green-fruit/shared';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { materialIds, prepareMaterials, readRedo } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/** 已经结算、准备下载时，连续查询失败这么多次，就停下来等人处理。 */
const MAX_FAILED_QUERIES = 8;
/** 余额不足、太频繁时，隔几个 retryMs 再试。平常 retryMs 是 2 秒，所以分别是 5 分钟和 10 秒。 */
const TOP_UP_RETRIES = 150;
const SLOW_DOWN_RETRIES = 5;
/** 查询次数的上限只用这么多，留一些给刚提交的和要下载的。 */
const QUERY_SHARE = 0.8;
/** 自己部署的机器连续几次说没有这个任务，才当成真的没有了。每次隔开平常的两倍，免得把一时的差错当真。 */
const LOST_AFTER = 4;
const LOST_CHECK_SLOWDOWN = 2;
/** 自己部署的机器还在回答，但一直取消不了：再试这么多次，就不再等它。 */
const MAX_FAILED_CANCELS = 3;

/**
 * 准备素材，上传，然后提交。只有 submitting 这一步保存成功之后，才会请供应商建任务。
 *
 * 任务已经是 submitting 时，是上一次没有收到回答，再交一次：供应商保证重复提交只算一次，才会这样。
 * 上一次可能已经收到了，所以这时哪一步出错，都不能说“确定没有提交”。
 */
export async function submitVideo(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<void> {
  const { db, signal } = context;
  const isRepeat = job.status === 'submitting';
  if (isRepeat && isOtherAccount(job, vendor)) {
    const reason = '没有收到回答之后换过密钥，可能换了账户，再交会重复生成';
    await transitions.markUnknown(db, job.id, reason);
    return;
  }
  // 人已经不要了，就不能再交，也不用别的办法去试探供应商：官方没有写明的，不能拿来判断有没有花钱。
  if (isRepeat && job.cancel_requested_at) {
    await transitions.markUnknown(db, job.id, '没有收到供应商的回答，也没有再交');
    return;
  }
  const giveUp = (reason: string) =>
    isRepeat ? transitions.markUnknown(db, job.id, reason) : transitions.fail(db, job, reason);

  let files: MaterialFile[];
  /** 给拍好的视频重做声音时才有。 */
  let redo: VideoSubmission['redo'];
  try {
    files = await prepareMaterials(context, job);
    redo = await readRedo(context, job, files);
    if (redo) files = files.filter((file) => file !== redo?.video && file !== redo?.voice);
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    await giveUp(`素材准备不了：${messageOf(error)}`);
    return;
  }

  const retryMs = backoff(context, job.attempts);
  let uploads: string[] | undefined;
  try {
    uploads = await vendor.upload?.(files, signal);
  } catch (error) {
    if (signal.aborted) return;
    // 这一次还没有建任务。
    if (error instanceof RejectedError) {
      await giveUp(`素材上传不了，没有提交：${messageOf(error)}`);
    } else {
      const problem = `素材还没有上传好，会自动再试：${messageOf(error)}`;
      await transitions.postpone(db, job, problem, retryMs);
      if (error instanceof RateLimitedError) await slowDown(context, job);
    }
    return;
  }
  if (signal.aborted) return;
  const started = isRepeat
    ? await transitions.startResubmitting(db, job)
    : await transitions.startSubmitting(db, job.id, vendor);
  // 再交时没有成功，多半是过了能放心再交的时间，会由 recoverInterrupted 标为状态不明。
  if (!started) return;
  const sent = { ...job, status: 'submitting' as const };

  const { request, scenario } = job.input as VideoInput;
  let received: Awaited<ReturnType<VideoVendor['submit']>>;
  try {
    received = await vendor.submit({
      jobId: job.id,
      prompt: request.prompt,
      durationSeconds: request.durationSeconds,
      aspectRatio: request.aspectRatio,
      files,
      scenario,
      ...(redo ? { redo } : {}),
      ...(request.seed === undefined ? {} : { seed: request.seed }),
      ...(uploads ? { uploads } : {}),
      // 素材可能要传几分钟，这时不能还写着机器没开。写不进去也不影响提交。
      onReady: () =>
        transitions.clearStall(db, sent).catch((error) => {
          console.warn(`任务 ${job.id} 的“机器没开”没有去掉：${messageOf(error)}`);
        }),
    });
  } catch (error) {
    const reason = messageOf(error);
    const isRefused = error instanceof RejectedError;
    const isNotSent = error instanceof RetryLaterError;
    await persist(`任务 ${job.id} 的提交结果`, async () => {
      if (!isRepeat && isRefused) return transitions.fail(db, sent, reason);
      if (!isRepeat && error instanceof NeedsTopUpError) {
        const delayMs = context.retryMs * TOP_UP_RETRIES;
        await transitions.returnToQueue(db, sent, reason, delayMs, { paused: true });
        await transitions.cancelUnsent(db, job.id);
        return transitions.holdQueue(db, job, delayMs, reason);
      }
      const limitMs = vendor.giveUpAfterMs?.submit;
      if (!isRepeat && isNotSent && isOverLimit(limitMs, job.refused_since)) {
        const waited = `等了 ${minutesOf(limitMs)} 分钟，先不再试，没有交上去`;
        return transitions.fail(db, sent, `${reason}。${waited}。开好之后请重新生成`);
      }
      if (!isRepeat && isNotSent) {
        const stall = error instanceof MachineOffError ? 'off' : undefined;
        const delayMs = Math.min(retryMs, leftOf(limitMs, job.refused_since));
        await transitions.returnToQueue(db, sent, reason, delayMs, { stall });
        await transitions.cancelUnsent(db, job.id);
        return error instanceof RateLimitedError ? slowDown(context, job) : undefined;
      }
      const isDone = !vendor.repeatable || isRefused;
      if (isDone || (await transitions.isCancelRequested(db, job.id))) {
        return transitions.markUnknown(db, job.id, reason);
      }
      // 过了能放心再交的时间，会由 recoverInterrupted 标为状态不明。
      const problem = `还没有收到供应商的回答，会自动再交，不会重复扣费：${reason}`;
      return transitions.postpone(db, sent, problem, retryMs);
    });
    return;
  }
  const { providerJobId, expiresAt = null } = received;
  await persist(`任务 ${job.id} 的供应商编号 ${providerJobId}`, () =>
    transitions.saveProviderJobId(db, job.id, providerJobId, expiresAt),
  );
}

/** 太频繁时，其余排队的也歇一会儿再交，不要一个接一个地被拒绝。 */
const slowDown = ({ db, retryMs }: Context, job: JobRow) =>
  transitions.holdQueue(db, job, retryMs * SLOW_DOWN_RETRIES);

/** 查询一次。查询失败只推迟下一次查询，不改变任务。 */
export async function pollVideo(context: Context, job: JobRow, vendor: VideoVendor): Promise<void> {
  const { db, signal } = context;
  const status = await queryOrPostpone(context, job, vendor);
  if (!status) return;
  switch (status.status) {
    case 'queued':
    case 'running':
    case 'paused': {
      if (job.cancel_requested_at) return cancelAtVendor(context, job, vendor, status.status);
      return transitions.updateProgress(
        db,
        job,
        status.status,
        await pollIntervalOf(context, job, vendor),
        {
          problem: status.status === 'paused' ? status.reason : '',
          expiresAt: status.expiresAt,
          overdueAt: overdueOf(job, vendor, status.status),
        },
      );
    }
    case 'cancelled':
      await transitions.confirmCancelled(db, job);
      return;
    case 'not_found':
      // 编号还要用，所以留着，不标为状态不明。换回原来的密钥就能接着查。
      if (isOtherAccount(job, vendor)) {
        await transitions.postpone(db, job, OTHER_ACCOUNT, await retryAfter(context, job, vendor));
      } else if (vendor.lostReason) {
        await confirmLost(context, job, vendor, vendor.lostReason);
      } else {
        await transitions.loseTrack(db, job, status.reason);
      }
      return;
    case 'unavailable':
      await transitions.needsChecking(
        db,
        job,
        status.reason,
        await retryAfter(context, job, vendor),
      );
      return;
    case 'failed':
      if (status.staleUploads) await vendor.forgetUploads?.(await materialIds(context, job));
      await transitions.fail(db, job, status.reason);
      return;
    case 'succeeded': {
      const model = videoModelOf(job);
      const isKnown = isUsage(job, status.usage);
      if (!model || (!isKnown && !status.resultUrl)) {
        const problem = '供应商说已经生成好，但没有给用量和下载地址，还不能结算，会继续查';
        await transitions.postpone(db, job, problem, await retryAfter(context, job, vendor));
        return;
      }
      // 没有给用量时，视频也已经在了，不能因此丢掉它：按请求的时长结算，并写明。
      const requested = requestedUsageOf(job);
      const usage = isKnown ? { ...requested, ...status.usage } : requested;
      const cents = modeOf(model, job.video_mode).cents(usage);
      const basis = isKnown
        ? undefined
        : `${doubtOf(job, status.usage)}，按请求的 ${usage.seconds} 秒`;
      const started = await transitions.startDownloading(db, job, cents, basis);
      if (started && !signal.aborted) {
        await download(context, { ...job, status: 'downloading', attempts: 0 }, vendor, status);
      }
    }
  }
}

/**
 * 重新查询得到新的链接，再下载。中断后、下载失败后都从这里接着来。供应商那里已经没有了，
 * 就用先前留下的文件再检查一次。
 */
export async function downloadVideo(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<void> {
  const status = await queryOrPostpone(context, job, vendor);
  if (!status) return;
  if (status.status === 'succeeded') return download(context, job, vendor, status);
  if (status.status === 'not_found') {
    const received = await findReceived(context, job);
    if (received) {
      return saveResult(context, job, { ...received, expectedMs: outputSecondsOf(job) * 1000 });
    }
    if (vendor.lostReason) return confirmLost(context, job, vendor, vendor.lostReason);
  }
  const reason =
    status.status === 'not_found'
      ? isOtherAccount(job, vendor)
        ? OTHER_ACCOUNT
        : '供应商那里已经找不到这个任务，可能过了保存期限'
      : status.status === 'unavailable'
        ? status.reason
        : `供应商返回的状态不对：${status.status}`;
  await transitions.failDownload(context.db, job, reason);
}

const download = (
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
  { resultUrl, usage }: { resultUrl: string | null; usage: VideoUsage },
) =>
  saveResult(context, job, {
    open: async () => {
      if (!resultUrl) throw new Error('供应商说已经生成好，但没有给下载地址');
      return vendor.download(resultUrl, context.signal);
    },
    // 供应商没有给时长时，和请求的比。差得多就停下来让人看过再决定，不能直接算完成。
    expectedMs: (isUsage(job, usage) ? usage.seconds : outputSecondsOf(job)) * 1000,
    expectedBy: isUsage(job, usage) ? undefined : '请求的',
    // 之前是按请求的时长结算的，把真正的时长也记下来，方便和账单对照。
    describe: isUsage(job, usage)
      ? undefined
      : (durationMs) =>
          `。文件实际 ${durationMs / 1000} 秒，之前按请求的 ${requestedUsageOf(job).seconds} 秒结算`,
  });

const requestedUsageOf = (job: JobRow) => requestedUsage((job.input as VideoInput).request);

/** 成片应该有多少秒。多数模型就是请求的，有的只能做某些帧数，会长一些。 */
const outputSecondsOf = (job: JobRow) => {
  const { seconds } = requestedUsageOf(job);
  // 重做声音的，画面有多少帧，出来就是多少帧。
  if ((job.input as Partial<SoundInput>).source) return seconds;
  return videoModelOf(job)?.outputSeconds?.(seconds) ?? seconds;
};

/** 提交之后换过密钥，而且不是同一把。新的密钥可能属于另一个账户，查不到以前的任务。 */
const isOtherAccount = (job: JobRow, vendor: VideoVendor) =>
  job.vendor_account !== null && vendor.account !== job.vendor_account;
const OTHER_ACCOUNT =
  '提交之后换过密钥，现在的密钥查不到这个任务，它可能属于另一个账户。请换回原来的密钥，会自动接着查';

/** 供应商说的时长和请求的相差不超过这么多秒，才照它结算。和检查文件用同一个标准，免得结算认了、检查又不认。 */
const USAGE_TOLERANCE_SECONDS = DURATION_TOLERANCE_MS / 1000;

/**
 * 用量来自供应商，可能缺失，也可能不对。每次都写明了要多长，所以差得多就不能拿来结算：请求 5 秒却按
 * 30 秒算，会平白占掉预算；太大时还存不进数据库，任务就一直卡在那里。缺了也不能当成 0。
 */
const isUsage = (job: JobRow, usage: Partial<VideoUsage> | undefined): usage is VideoUsage =>
  isLengthAsRequested(job, usage) &&
  Number.isInteger(usage?.images) &&
  Number(usage?.images) >= 0 &&
  isVideoAsRequested(job, usage);

/** 参考视频是我们发的，知道有多长。没有给时按我们发的算，不影响别的用量；0 是供应商说没有收它的钱。 */
const isVideoAsRequested = (job: JobRow, usage: Partial<VideoUsage> | undefined) =>
  usage?.videoSeconds === undefined ||
  usage.videoSeconds === 0 ||
  Math.abs(usage.videoSeconds - (requestedUsageOf(job).videoSeconds ?? 0)) <=
    USAGE_TOLERANCE_SECONDS;

const isLengthAsRequested = (job: JobRow, usage: Partial<VideoUsage> | undefined) =>
  Number(usage?.seconds) > 0 &&
  Math.abs(Number(usage?.seconds) - outputSecondsOf(job)) <= USAGE_TOLERANCE_SECONDS;

/** 供应商给的用量为什么不能用。 */
function doubtOf(job: JobRow, usage: Partial<VideoUsage> | undefined): string {
  const seconds = Number(usage?.seconds);
  if (!(seconds > 0)) return '供应商没有给时长';
  if (!isLengthAsRequested(job, usage)) return `供应商说有 ${seconds} 秒，和请求的差太多`;
  if (!isVideoAsRequested(job, usage)) {
    return `供应商说参考视频有 ${usage?.videoSeconds} 秒，和发出去的差太多`;
  }
  return '供应商没有给全用量';
}

async function queryOrPostpone(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<VideoStatus | null> {
  const { db } = context;
  try {
    return await vendor.query(job.provider_job_id ?? '', context.signal, {
      jobId: job.id,
      isClaimed: job.claimed,
      // 准备下载时已经试过，再来就是上次的链接不能用。
      freshLink: job.status === 'downloading' && job.attempts > 0,
    });
  } catch (error) {
    if (context.signal.aborted) return null;
    const problem = `查询暂时失败：${messageOf(error)}`;
    const delayMs = await retryAfter(context, job, vendor);
    if (error instanceof RateLimitedError) {
      // 整体太快了，所以比平常还要慢，也不算这个任务的失败。
      await transitions.postpone(db, job, problem, delayMs * 2, { counts: false });
    } else if (vendor.giveUpAfterMs) {
      const isOff = error instanceof UnreachableError;
      await waitForMachine(context, job, vendor, {
        stall: isOff ? 'off' : 'error',
        problem: isOff ? messageOf(error) : `查不到进展：${messageOf(error)}`,
        delayMs,
      });
    } else {
      await postponeQuery(context, job, problem, delayMs);
    }
    return null;
  }
}

/** 一直没有进展，已经超过这个供应商最多等的时间。 */
const isOverLimit = (limitMs: number | undefined, since: Date | null): limitMs is number =>
  limitMs !== undefined && since !== null && Date.now() - since.getTime() >= limitMs;
/** 离时限还有多久。隔得越来越久的重试不能越过它，否则停下的时间会比写的晚。 */
const leftOf = (limitMs: number | undefined, since: Date | null) =>
  limitMs === undefined
    ? Number.POSITIVE_INFINITY
    : Math.max(0, limitMs - (since ? Date.now() - since.getTime() : 0));
const minutesOf = (ms: number) => Math.max(1, Math.round(ms / 60_000));

/**
 * 到什么时候还没有结果，就让人决定还等不等。前面有多少条、要等多久都不知道，所以从开始生成算起：还在排队的一直往后
 * 推，开始之后就不再变。
 */
const overdueOf = (
  job: JobRow,
  { overdueAfterMs }: VideoVendor,
  status: 'queued' | 'running' | 'paused',
): Date | undefined =>
  overdueAfterMs === undefined || (status === 'running' && job.provider_status === 'running')
    ? undefined
    : new Date(Date.now() + overdueAfterMs);

/**
 * 自己部署的机器查不到进展：连不上，一直出错，或者说没有这个任务。人已经不要了的马上结束，结束之前再请它取消一次；
 * 一直这样的，到时间也结束，不让人一直等。不收钱，所以结束了也不会再扣费。
 */
export async function waitForMachine(
  { db, signal }: Context,
  job: JobRow,
  /** 供应商打不开时没有 cancel，例如密钥解不开。 */
  { giveUpAfterMs, cancel }: Pick<VideoVendor, 'giveUpAfterMs'> & Partial<VideoVendor>,
  { stall, problem, delayMs }: { stall: Stall; problem: string; delayMs: number },
): Promise<void> {
  if (job.status === 'submitted' && job.cancel_requested_at) {
    // 连不上的也通知不到。连得上、只是查询出错的，取消可能还是好的。
    const isTold =
      stall === 'error' &&
      cancel !== undefined &&
      (await cancel(job.provider_job_id ?? '', signal).then(
        () => true,
        () => false,
      ));
    if (signal.aborted) return;
    await transitions.confirmCancelled(db, job, isTold ? CANCELLED : describeUntold(problem));
    return;
  }
  const limitMs = giveUpAfterMs?.query;
  if (!isOverLimit(limitMs, job.stalled_since)) {
    const nextMs = Math.min(delayMs, leftOf(limitMs, job.stalled_since));
    await transitions.postpone(db, job, problem, nextMs, { stall });
    return;
  }
  const waited = `${problem}。等了 ${minutesOf(limitMs)} 分钟，先不等了`;
  if (job.status === 'downloading') {
    await transitions.failDownload(db, job, waited);
    return;
  }
  const next =
    stall === 'off'
      ? '机器关过的话，这个任务已经没了，请重新生成；只是隧道断了的话，接好之后点“接着查”'
      : '改好之后点“接着查”，做好了的会取回来；机器重新开过的话，这个任务已经没了，请重新生成';
  await transitions.stopFree(db, job, `${waited}。${next}`);
}

const CANCELLED = '机器已取消，没有另外花钱';
const describeUntold = (problem: string) =>
  `已取消。${problem}，没有通知到机器；它还开着的话，会把这一条做完，不影响这里`;

/**
 * 机器说没有这个任务。要取消的就是已经取消了，例如上一次取消其实成功了，只是没有收到回答。其余的隔一段时间再问，
 * 连续几次都这样才算没有了，之后人还可以接着查。
 */
async function confirmLost(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
  reason: string,
): Promise<void> {
  const { db } = context;
  if (job.status === 'submitted' && job.cancel_requested_at) {
    await transitions.confirmCancelled(db, job, '已取消，机器上已经没有这个任务，没有另外花钱');
  } else if (job.missing_times + 1 >= LOST_AFTER) {
    await transitions.stopFree(db, job, reason);
  } else {
    // 之前连不上时已经隔得很久了，这里不接着加长，免得迟迟定不下来。
    const delayMs = (await pollIntervalOf(context, job, vendor)) * LOST_CHECK_SLOWDOWN;
    const problem = '机器说没有这个任务，会再问几次，确认之后再决定';
    await waitForMachine(context, job, vendor, { stall: 'missing', problem, delayMs });
  }
}

/** 这次没有查到。还没有结算的一直查下去，由人决定要不要等；已经结算的停下来等人重试。 */
export async function postponeQuery(
  { db }: Context,
  job: JobRow,
  problem: string,
  delayMs: number,
): Promise<void> {
  if (job.status === 'downloading' && job.attempts + 1 >= MAX_FAILED_QUERIES) {
    await transitions.failDownload(db, job, `一直查不到下载地址。${problem}`);
    return;
  }
  await transitions.postpone(db, job, problem, delayMs);
}

/** 没有查到时，隔多久再查。不比平常查得更勤，否则任务多时会把次数都占掉。 */
const retryAfter = async (context: Context, job: JobRow, vendor: VideoVendor) =>
  Math.max(await pollIntervalOf(context, job, vendor), backoff(context, job.attempts));

/**
 * 多久之后再查。供应商限制每分钟总共查询几次时，任务越多，每个任务查得越少。可能要等很久的，
 * 等得越久查得越少：等了 1 小时的，每 3 分钟查一次。再随机错开一些，免得重新启动之后总是一起查。
 */
async function pollIntervalOf(
  { db }: Context,
  job: JobRow,
  { pollIntervalMs, slowestPollMs = 0, queriesPerMinute }: VideoVendor,
): Promise<number> {
  const waitedMs = Date.now() - job.created_at.getTime();
  const slowed = Math.max(pollIntervalMs, Math.min(slowestPollMs, waitedMs / 20));
  const jitter = 1 + Math.random() * 0.2;
  if (!queriesPerMinute) return slowed * jitter;
  const { count } = await db
    .selectFrom('jobs')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('status', '=', 'submitted')
    // 上限按账户算，同一家的几个模型合在一起。
    .where('provider_id', 'is not distinct from', job.provider_id)
    .where('simulated', '=', job.simulated)
    .where('video_mode', '=', job.video_mode)
    .executeTakeFirstOrThrow();
  return jitter * Math.max(slowed, (Number(count) * 60_000) / (queriesPerMinute * QUERY_SHARE));
}

async function cancelAtVendor(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
  status: 'queued' | 'running' | 'paused',
) {
  const { db, signal } = context;
  if (status === 'running' && !vendor.cancelsRunning) {
    await transitions.refuseCancel(db, job, '供应商已经开始生成');
    return;
  }
  try {
    await vendor.cancel(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return;
    // 自己的机器不收钱，也就不用等它答应。
    if (vendor.giveUpAfterMs && job.attempts + 1 >= MAX_FAILED_CANCELS) {
      await transitions.confirmCancelled(db, job, describeUntold(`取消不了：${messageOf(error)}`));
      return;
    }
    if (error instanceof RejectedError && !vendor.giveUpAfterMs) {
      await transitions.refuseCancel(db, job, messageOf(error));
      return;
    }
    // 不知道取消成没成功，下一次查询就能知道。
    const problem = `取消暂时失败，会再试：${messageOf(error)}`;
    await transitions.postpone(db, job, problem, vendor.pollIntervalMs);
    return;
  }
  await transitions.confirmCancelled(db, job, vendor.giveUpAfterMs && CANCELLED);
}
