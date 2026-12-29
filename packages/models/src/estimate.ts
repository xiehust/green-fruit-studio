import {
  type BreakdownContent,
  type EpisodeEstimate,
  groupSegments,
  linesOf,
  lineText,
  locationsOf,
  type ScriptSource,
  type SegmentLimits,
  shotsOf,
} from '@green-fruit/shared';
import { MINIMAX_H3 } from './minimax-h3.ts';
import { SPEECH_28_HD } from './speech.ts';
import { modeOf } from './video.ts';

/** 生成段的上下限，取自默认的视频模型。 */
export const SEGMENT_LIMITS: SegmentLimits = {
  minMs: MINIMAX_H3.capabilities.minSeconds * 1000,
  maxMs: MINIMAX_H3.capabilities.maxSeconds * 1000,
  stepMs: 1000,
};

/** 平均每段生成几个候选才选定。 */
const CANDIDATES = 3;
/** 选用后的 2K 版每秒 0.3 元，图片每张最多 0.27 元。还没有接入，所以先写在这里，依据见 docs/design.md。 */
const UPSCALE_CENTS_PER_SECOND = 30;
const IMAGE_CENTS = 27;
/** 每张定稿图、画面稿平均出几次才满意。 */
const IMAGE_TRIES = 2;

/** 确认之前先估计整集要花多少。只是估计，提交时另有报价。 */
export function estimateEpisode(source: ScriptSource, content: BreakdownContent): EpisodeEstimate {
  const { minSeconds, maxSeconds } = MINIMAX_H3.capabilities;
  const lengths = content.scenes
    .flatMap((scene) => groupSegments(scene.shots, SEGMENT_LIMITS))
    .map((shots) => {
      const total = shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000;
      return Math.min(maxSeconds, Math.max(minSeconds, Math.ceil(total)));
    });
  const video = lengths.reduce(
    (sum, seconds) => sum + modeOf(MINIMAX_H3, null).cents({ seconds, images: 0 }) * CANDIDATES,
    0,
  );
  const seconds = lengths.reduce((sum, one) => sum + one, 0);
  const speech = linesOf(content).reduce(
    (sum, line) => sum + SPEECH_28_HD.cents(SPEECH_28_HD.characters(lineText(source, line))),
    0,
  );
  // 每个角色三张定稿图，每个地点一张，每个镜头一张画面稿。
  const images =
    content.characters.length * 3 + locationsOf(content).length + shotsOf(content).length;
  const parts = [
    { label: `视频候选，平均每段 ${CANDIDATES} 个`, cents: video },
    { label: '选用后的 2K 版', cents: seconds * UPSCALE_CENTS_PER_SECOND },
    { label: '定稿图和画面稿', cents: images * IMAGE_TRIES * IMAGE_CENTS },
    { label: '配音', cents: speech },
  ];
  return { cents: parts.reduce((sum, part) => sum + part.cents, 0), parts };
}
