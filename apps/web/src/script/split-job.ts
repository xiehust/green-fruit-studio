import type { Job, ScriptEpisodeSummary, TextModelQuote } from '@green-fruit/shared';
import { formatYuan, SIMULATED_NOTE } from '../money.ts';
import type { Offer } from '../PriceHold.tsx';

/** 提交时写明看到的是哪一次拆分：别处又拆过的话，服务器不会再拆一次。 */
export const seenEpisode = ({ id, job }: Pick<ScriptEpisodeSummary, 'id' | 'job'>) => ({
  id,
  lastJobId: job?.id ?? null,
});

/** 开始拆之前写明要花多少，以及最多可能要多少。没有填单价时金额是 null。 */
export function describeEstimate(
  model: TextModelQuote,
  episodes: readonly Pick<ScriptEpisodeSummary, 'estimatedCents' | 'maxCents'>[],
): string {
  if (model.simulated) return '不花钱';
  if (!model.priced) return '还没有填单价，只记用量，不知道要花多少钱';
  const total = (key: 'estimatedCents' | 'maxCents') =>
    formatYuan(episodes.reduce((sum, episode) => sum + (episode[key] ?? 0), 0));
  return `大约 ${total('estimatedCents')}，最多 ${total('maxCents')}`;
}

/** 开始拆的按钮要做的是什么、多少钱，给 PriceHold 用。没有能改的选项，所以变了都不是人在这里改的。 */
export const splitOffer = (
  model: TextModelQuote | undefined,
  episodes: readonly Pick<ScriptEpisodeSummary, 'id' | 'estimatedCents' | 'maxCents'>[],
): Offer => ({
  text: model ? `${model.modelLabel}，${describeEstimate(model, episodes)}` : null,
  items: [model?.fingerprint, episodes.map(({ id }) => id)],
  isReal: model?.simulated === false,
  // 这里没有可以选的，变了都要停。
  isPicked: false,
  choice: '',
  facts: {},
});

/** 这一次拆分花了多少。没有拆成时也要说清楚有没有花钱。 */
export function describeSplitCost(job: Job): string {
  if (job.simulated) return SIMULATED_NOTE;
  if (job.costState === 'released') return '没有花钱';
  if (job.costState === 'reserved') return `占用预算 ${formatYuan(job.costCents)}`;
  return job.costCents > 0 ? `花费 ${formatYuan(job.costCents)}` : '没有填单价，只记了用量';
}

export const describeTokens = ({ usage }: Job): string =>
  usage
    ? `输入 ${usage.inputTokens.toLocaleString()}，输出 ${usage.outputTokens.toLocaleString()} token`
    : '供应商没有给能用的用量';

/** 拆分经过的几步，现在在第几步，从 0 开始。 */
export const SPLIT_STEPS = ['排队', '模型在拆', '核对和改正', '存成拆分稿'] as const;
export function splitStep(job: Job): number {
  if (job.status === 'queued') return 0;
  // 第一次回答不合格时，会带着错误再问一次。
  return job.events.some(({ message }) => message.startsWith('第 1 次回答')) ? 2 : 1;
}

export function describeProgress(job: Job, workerRunning: boolean): string {
  if (job.status === 'queued') {
    return workerRunning
      ? '在后台排队，还没有发给模型。前面的做完就轮到它。'
      : '后台任务进程没有在运行，还没有发给模型。启动后会自动开始。';
  }
  const received =
    job.receivedChars > 0 ? `，已经收到 ${job.receivedChars.toLocaleString()} 个字符` : '';
  return splitStep(job) === 2
    ? `第一次的回答有几处不合格，正在请模型改正${received}。`
    : received
      ? `模型正在写场和镜头${received}。`
      : '已经发给模型，正在等它开始回答。';
}
