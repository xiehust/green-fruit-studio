import type { BatchOptions, BatchQuote, EpisodeCanvas, EpisodeProgress } from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { formatYuan } from '../money.ts';

/** 补齐一场要多少钱，以及有没有能做的。 */
export interface FillPrice {
  /** 没有读到报价时为 false。这时按钮还在，只是不写金额。 */
  isRead: boolean;
  /** 写在按钮上，例如“2.00 元（模拟）”。没有能做的、或者没有读到时为空。 */
  text: string;
  /** 有几段还不能做，要先处理别的。 */
  blocked: number;
}

/** 还没有读过时为 null。 */
export type FillQuote = BatchQuote | 'unread' | null;

/** 等连着的几次变化都过去了再问，免得一个一个地问。 */
const SETTLE_MS = 400;

/**
 * 整集报一次价，再按场分开，写在“补齐”的按钮上。只是让人先有个数：真正提交时，报价框会重新报一次，
 * 提交的和那里看到的一致。没有读到时不写金额，照样能打开报价框。
 */
export function useFillPrices(canvas: EpisodeCanvas, progress: EpisodeProgress): FillQuote {
  const episodeId = canvas.episode.id;
  const [quote, setQuote] = useState<FillQuote>(null);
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: canvas 和 key 变化表示要重新报价
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const body: BatchOptions = { scope: { kind: 'episode', id: episodeId } };
      try {
        const latest = await api<BatchQuote>('POST', '/api/batches/quote', {
          body,
          signal: controller.signal,
          isRead: true,
        });
        if (!controller.signal.aborted) setQuote(latest);
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        // 旧的价格可能已经不对，宁可不写。
        if (!controller.signal.aborted) setQuote('unread');
      }
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [episodeId, canvas, key]);
  return quote;
}

/** 一场的价格；不写是哪一场，就是整集的。 */
export function priceOf(quote: FillQuote, sceneId?: string): FillPrice | null {
  if (!quote) return null;
  if (quote === 'unread') return { isRead: false, text: '', blocked: 0 };
  const isHere = (item: { sceneId: string }) => sceneId === undefined || item.sceneId === sceneId;
  const totals = { simulated: 0, real: 0 };
  const items = quote.items.filter(isHere);
  for (const { speech, video } of items) {
    if (speech) totals[speech.simulated ? 'simulated' : 'real'] += speech.cents;
    if (video) totals[video.simulated ? 'simulated' : 'real'] += video.cents * video.candidates;
  }
  const text = [
    totals.real > 0 && formatYuan(totals.real),
    (totals.simulated > 0 || totals.real === 0) && `${formatYuan(totals.simulated)}（模拟）`,
  ];
  return {
    isRead: true,
    text: items.length > 0 ? text.filter(Boolean).join('，另有 ') : '',
    blocked: quote.blocked.filter(isHere).length,
  };
}
