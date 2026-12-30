import type {
  BatchOptions,
  BatchQuote,
  BatchScope,
  EpisodeCanvas,
  EpisodeProgress,
} from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { type Carried, carriedOf, optionsOf, useAllCarried } from '../batch/carried.ts';
import { formatYuan } from '../money.ts';

/** 补齐一场要多少钱，以及有没有能做的。 */
export interface FillPrice {
  /** 没有读到报价时为 false。这时按钮还在，只是不写金额。 */
  isRead: boolean;
  /** 写在按钮上，例如“2.00 元（模拟）”。没有能做的、或者没有读到时为空。 */
  text: string;
  /** 有几段还不能做，要先处理别的。 */
  blocked: number;
  /** 整个报价里有几段可能过期。没有别的能做时，也能打开报价框，勾上再做。 */
  expired: number;
}

/** 还没有读过时为 null。 */
export type FillQuote = BatchQuote | 'unread' | null;

/** 每一处按钮各按自己的做法报价，和点开之后的报价框一致。 */
export interface FillQuotes {
  whole: FillQuote;
  /** 各场默认的做法，一次报完再按场分开。 */
  scenes: FillQuote;
  /** 第一步选过别的做法的那几场，见 carried.ts。 */
  own: Readonly<Record<string, FillQuote>>;
}
const NOT_YET: FillQuotes = { whole: null, scenes: null, own: {} };

/** 等连着的几次变化都过去了再问，免得一个一个地问。 */
const SETTLE_MS = 400;

/**
 * 写在“补齐”的按钮上，只是让人先有个数：真正提交时，报价框会重新报一次，提交的和那里看到的一致。
 * 没有读到时不写金额，照样能打开报价框。
 */
export function useFillPrices(canvas: EpisodeCanvas, progress: EpisodeProgress): FillQuotes {
  const { episode } = canvas;
  const [quotes, setQuotes] = useState(NOT_YET);
  const carried = useAllCarried();
  // 改了内容之后画布会重新读，价格跟着重新算，例如时长变了。生成途中只看进度有没有变：填完了、
  // 配音好了、有了候选，或者又有任务在做。
  const key = JSON.stringify(
    progress.shots.map(({ shotId, stage, reasons, active, candidates, speech }) => [
      shotId,
      stage,
      reasons,
      active,
      candidates,
      speech,
    ]),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: canvas、key 和 carried 变化表示要重新报价
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const ask = async (body: BatchOptions): Promise<FillQuote> => {
      try {
        const options = { body, signal, isRead: true };
        return await api<BatchQuote>('POST', '/api/batches/quote', options);
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        // 旧的价格可能已经不对，宁可不写。
        return 'unread';
      }
    };
    const askCarried = (scope: BatchScope, carried: Carried) =>
      ask({ scope, ...optionsOf(carried), exclude: [...carried.exclude] });
    const timer = setTimeout(async () => {
      const scope = { kind: 'episode', id: episode.id } as const;
      const chosen = carriedOf(scope);
      const scenes = ask({ scope });
      const own = episode.scenes.flatMap(({ id }) => {
        const scene = { kind: 'scene', id } as const;
        const found = carriedOf(scene);
        return found ? [{ id, quote: askCarried(scene, found) }] : [];
      });
      const next: FillQuotes = {
        whole: await (chosen ? askCarried(scope, chosen) : scenes),
        scenes: await scenes,
        own: Object.fromEntries(
          await Promise.all(own.map(async ({ id, quote }) => [id, await quote] as const)),
        ),
      };
      if (!signal.aborted) setQuotes(next);
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [episode.id, canvas, key, carried]);
  return quotes;
}

/** 一场的价格；不写是哪一场，就是整集的。 */
export function priceOf(quote: FillQuote, sceneId?: string): FillPrice | null {
  if (!quote) return null;
  if (quote === 'unread') return { isRead: false, text: '', blocked: 0, expired: 0 };
  const isHere = (item: { sceneId: string }) => sceneId === undefined || item.sceneId === sceneId;
  const totals = { simulated: 0, real: 0 };
  let hasFree = false;
  const items = quote.items.filter((item) => item.included && isHere(item));
  for (const { speech, video } of items) {
    if (speech) {
      totals.simulated += speech.cents - speech.real.cents;
      totals.real += speech.real.cents;
    }
    if (video?.free) hasFree = true;
    if (video) totals[video.simulated ? 'simulated' : 'real'] += video.cents * video.candidates;
  }
  const text = [
    totals.real > 0 && formatYuan(totals.real),
    hasFree && totals.real === 0 && '不另外计费',
    (totals.simulated > 0 || (totals.real === 0 && !hasFree)) &&
      `${formatYuan(totals.simulated)}（模拟）`,
  ];
  return {
    isRead: true,
    text: items.length > 0 ? text.filter(Boolean).join('，另有 ') : '',
    blocked: quote.blocked.filter(isHere).length,
    expired: quote.expired,
  };
}
