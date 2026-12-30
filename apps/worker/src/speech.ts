import { transitions } from '@green-fruit/jobs';
import {
  isMinimaxVoice,
  minimaxSpeech,
  NeedsTopUpError,
  NoAudioError,
  RejectedError,
  RetryLaterError,
  SIMULATED_SPEECH,
  type SpeechInput,
  type SpeechVendor,
} from '@green-fruit/models';
import { type Context, type JobRow, messageOf, persist } from './context.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/** 限流或者连不上，最多等几个 retryMs，平常是 10 分钟。确定没有执行，但也不能没完没了，几小时后才突然扣费。 */
const REFUSED_RETRIES = 300;
const GIVEN_UP = '试了 10 分钟都不行，没有配音，这几次没有扣费。请过一会儿再生成';
const MINUTE_MS = 60_000;

/**
 * 合成一句配音，或者一个音色的试听。一次请求就有结果，没有编号，所以途中断开就是状态不明，不自动重交；拿到的结果也
 * 只有这一份：先结算并原样存进数据库，再写文件和检查。
 */
export async function synthesize(
  context: Context,
  job: JobRow,
  vendor: SpeechVendor,
): Promise<void> {
  const { db } = context;
  const waitMs = takeTurn(job.provider_id, vendor.requestsPerMinute);
  if (waitMs > 0) {
    await transitions.waitForTurn(db, job.id, waitMs);
    return;
  }
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const sent = { ...job, status: 'submitting' as const };
  const { text, voiceId, scenario, site, delivery } = job.input as SpeechInput;
  let result: Awaited<ReturnType<SpeechVendor['synthesize']>>;
  try {
    result = await vendor.synthesize({ jobId: job.id, text, voiceId, scenario, delivery });
  } catch (error) {
    await persist(`任务 ${job.id} 的提交结果`, () => writeFailure(context, job, error));
    return;
  }

  const model = isMinimaxVoice(voiceId) ? minimaxSpeech(site ?? 'cn') : SIMULATED_SPEECH;
  // 供应商没有给用量时按提交的文字算，计费规则是公开的，不能因此丢掉结果。
  const characters =
    result.characters > 0 ? result.characters : model.characters(text, delivery?.sounds);
  const received = await persist(`任务 ${job.id} 的配音`, () =>
    transitions.receiveResult(
      db,
      job.id,
      result.audio,
      // 供应商给的数字可能离谱，最多按报价的十倍记。
      Math.min(model.cents(characters), Math.max(job.estimated_cents, 1) * 10),
      { expectedMs: result.durationMs },
    ),
  );
  if (!received) return;
  await saveResult(
    context,
    { ...sent, status: 'downloading', attempts: 0 },
    {
      open: async () => ({ content: result.audio, bytes: null }),
      expectedMs: result.durationMs,
    },
  );
}

async function writeFailure(context: Context, job: JobRow, error: unknown) {
  const { db, retryMs } = context;
  const sent = { ...job, status: 'submitting' as const };
  const reason = messageOf(error);
  if (error instanceof NeedsTopUpError) {
    const problem = `${reason}，没有扣费。充值之后请重新生成`;
    await transitions.fail(db, sent, problem);
    if (job.provider_id) await transitions.failQueuedOf(db, job.provider_id, problem);
    return;
  }
  if (error instanceof RetryLaterError) {
    const waitedMs = Date.now() - (job.refused_since?.getTime() ?? Date.now());
    if (waitedMs > REFUSED_RETRIES * retryMs) {
      return transitions.fail(db, sent, `${reason}。${GIVEN_UP}`);
    }
    await transitions.returnToQueue(db, sent, reason, backoff(context, job.attempts));
    return transitions.cancelUnsent(db, job.id);
  }
  if (error instanceof RejectedError) return transitions.fail(db, sent, reason);
  if (error instanceof NoAudioError) {
    return transitions.failCharged(db, sent, reason, job.estimated_cents);
  }
  return transitions.markUnknown(db, job.id, reason);
}

/** 每个供应商最近一分钟里交了几次，各是什么时候。只有一个后台进程在交，所以记在内存里就行。 */
const sentAt = new Map<string, number[]>();

/** 能交就记下这一次，返回 0；这一分钟满了，返回还要等多久。 */
function takeTurn(providerId: string | null, perMinute: number | undefined): number {
  if (!providerId || !perMinute) return 0;
  const now = Date.now();
  const recent = (sentAt.get(providerId) ?? []).filter((at) => now - at < MINUTE_MS);
  sentAt.set(providerId, recent);
  const [first] = recent;
  if (first !== undefined && recent.length >= perMinute) return first + MINUTE_MS - now;
  recent.push(now);
  return 0;
}

/** 上次没有保存好的配音，用数据库里留着的内容接着保存。 */
export async function resumeSpeech(context: Context, job: JobRow): Promise<void> {
  const received = await findReceived(context, job);
  if (received) return saveResult(context, job, received);
  await transitions.failDownload(context.db, job, '收到的内容找不到了');
}
