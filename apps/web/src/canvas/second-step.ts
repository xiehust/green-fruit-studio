import type { ShotProgress } from '@green-fruit/shared';
import { describeCount } from '../batch/words.ts';
import { type FillQuote, priceOf } from './prices.ts';

/** 补齐的第二步，写在右边的“下一步”和下面那一排的按钮上，两处一样。 */
export interface SecondStep {
  text: string;
  /** 例如“2 个视频”。 */
  count: string;
  price: string;
  /** 报价框里已经包括的镜头，别处不再写一遍。 */
  covered: ReadonlySet<string>;
}

/**
 * 补齐分两步：先配音，配音好了才知道视频多少钱，要再点一次。第一步做完之后，醒目地提醒还有第二步。
 * 还有正在配音的，等它们都好了再说，免得个数和金额一直变。
 */
export function secondStepOf(
  progress: readonly ShotProgress[],
  quote: FillQuote,
  /** 平常那个按钮上写的。 */
  usual = '补齐整集',
): SecondStep | null {
  if (!quote || quote === 'unread') return null;
  const items = quote.items.filter(({ included }) => included);
  const silent = progress.filter(({ stage }) => stage === 'no_speech');
  if (silent.some(({ active }) => active === 'busy')) return null;
  const spoken = new Set(
    // 照标准音说的一步就好，没有“接着”。
    progress
      .filter(({ speech }) => speech.lines > 0 && !speech.isSpoken)
      .map(({ shotId }) => shotId),
  );
  const isReady = items.some(
    ({ speech, video, shots }) => video && !speech && shots.some(({ id }) => spoken.has(id)),
  );
  const price = priceOf(quote);
  if (!isReady || !price) return null;
  // 有的没有配成，或者中途又加了有台词的，这一次还要接着配，不能说配音好了。第一次打开的作品也可能是
  // 这样，所以也不说“接着”。
  const isSpoken = silent.length === 0 && items.every(({ speech }) => !speech);
  return {
    text: isSpoken ? '配音好了，接着生成视频' : usual,
    count: describeCount(quote),
    price: price.text,
    covered: new Set(items.flatMap(({ shots }) => shots.map(({ id }) => id))),
  };
}
