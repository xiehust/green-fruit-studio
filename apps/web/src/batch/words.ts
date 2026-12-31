import type { BatchItem, BatchProgress, BatchQuote, BatchTotal } from '@green-fruit/shared';
import { formatPrice, formatYuan } from '../money.ts';

/** 报价框里的文字，都由报价算出。 */

export const shotsLabel = (shots: readonly { number: number }[]) =>
  `镜头 ${shots.map(({ number }) => number).join('、')}`;

/** 这一段要做什么。 */
export function describeWork({ speech, video, videoLater }: BatchItem): string {
  const parts = [
    speech && `配 ${speech.lines} 句台词${describeVoices(speech.real.voices)}`,
    video &&
      `${video.opening ? `从开场图第 ${video.opening.number} 张开始，` : ''}${video.remake ? '再出' : '出'} ${video.candidates} 个视频候选`,
  ].filter(Boolean);
  const later = videoLater ? '。配音好了之后再出视频，到时要另外确认' : '';
  return `${parts.join('，')}${later}`;
}

/** 这一段的钱，真的和模拟的分开。自己部署的不收钱，写明。 */
export function describeCents({ speech, video, cents }: BatchItem): string {
  const real =
    (speech?.real.cents ?? 0) + (video && !video.simulated ? video.cents * video.candidates : 0);
  const isAnyReal = (speech?.real.lines ?? 0) > 0 || (video !== null && !video.simulated);
  if (!isAnyReal) return formatPrice(cents, true);
  if (real === 0 && video?.free) return formatPrice(0, false, true);
  return cents > real
    ? `${formatYuan(real)}，另有 ${formatPrice(cents - real, true)}`
    : formatYuan(real);
}

/** 这一段的钱怎么算出来的。 */
export function describePrice({ speech, video }: BatchItem): string {
  const parts: string[] = [];
  if (speech) {
    const { lines, characters, cents, real } = speech;
    const isMixed = real.lines > 0 && real.lines < lines;
    const own = isMixed
      ? `${real.lines} 句真的 ${formatYuan(real.cents)}，另外 ${lines - real.lines} 句是模拟的`
      : formatYuan(cents);
    parts.push(`配音 ${characters} 个计费字符，${own}`);
  }
  if (video) {
    const { seconds, images, candidates, lengthCents, previzCents, imageCents, cents, free } =
      video;
    if (free) return [...parts, `${seconds} 秒，不另外计费`].join('；');
    const previz = previzCents > 0 ? `，带着的白模另加 ${formatYuan(previzCents)}` : '';
    const extra = imageCents > 0 ? `，${images} 张参考图另加 ${formatYuan(imageCents)}` : '';
    const each = `${seconds} 秒 ${formatYuan(lengthCents)}${previz}${extra}`;
    parts.push(candidates > 1 ? `${each}，每个 ${formatYuan(cents)} × ${candidates} 个` : each);
  }
  return parts.join('；');
}

/** 真的配音用哪几个音色，多的只写几个。 */
const describeVoices = (voices: readonly string[]) =>
  voices.length === 0
    ? ''
    : `（音色：${voices.slice(0, 3).join('、')}${voices.length > 3 ? `等 ${voices.length} 个` : ''}）`;
export const voicesIn = ({ items }: BatchQuote): string =>
  describeVoices([
    ...new Set(
      items.flatMap(({ included, speech }) => (included ? (speech?.real.voices ?? []) : [])),
    ),
  ]);

/** 一共有什么，例如“5 句配音、12 个视频”。 */
export function describeCount({ items }: BatchQuote): string {
  const chosen = items.filter(({ included }) => included);
  const lines = chosen.reduce((sum, { speech }) => sum + (speech?.lines ?? 0), 0);
  const videos = chosen.reduce((sum, { video }) => sum + (video?.candidates ?? 0), 0);
  return [lines > 0 && `${lines} 句配音`, videos > 0 && `${videos} 个视频`]
    .filter(Boolean)
    .join('、');
}

/** 这一次只配音的有几段，配音好了要再来一次才出视频。 */
export const countLater = ({ items }: BatchQuote): number =>
  items.filter(({ included, videoLater }) => included && videoLater).length;

/** 预算够不够。没有设上限时为空，另外提醒。 */
export function describeLeft({ leftCents, jobs }: BatchTotal): string {
  if (leftCents === null || jobs === 0) return '';
  return leftCents >= 0
    ? `提交之后预算还剩 ${formatYuan(leftCents)}`
    : `超过预算，还差 ${formatYuan(-leftCents)}`;
}

/** 一批做到哪里了。 */
export function describeProgress(batch: BatchProgress): string {
  const { queued, submitted, succeeded, failed, cancelled, attention } = batch;
  return [
    queued > 0 && `${queued} 个在排队`,
    submitted > 0 && `${submitted} 个已经提交`,
    succeeded > 0 && `${succeeded} 个做好了`,
    attention > 0 && `${attention} 个等你处理`,
    failed > 0 && `${failed} 个没有成功`,
    cancelled > 0 && `${cancelled} 个取消了`,
  ]
    .filter(Boolean)
    .join('，');
}
