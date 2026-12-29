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
  VIDEO_MODE_LABELS,
  type VideoMode,
} from '@green-fruit/shared';
import { IMAGE_MODELS } from './image.ts';
import { MINIMAX_H3 } from './minimax-h3.ts';
import { SPEECH_28_HD } from './speech.ts';
import { modeOf, type VideoModel } from './video.ts';

/** 用这个视频模型时，生成段的上下限。 */
export const segmentLimitsOf = ({
  capabilities: { minSeconds, maxSeconds },
}: Pick<VideoModel, 'capabilities'>): SegmentLimits => ({
  minMs: minSeconds * 1000,
  maxMs: maxSeconds * 1000,
  stepMs: 1000,
});
/** 读模型的回答时用的上下限。这时不看作品选了哪个视频模型，按上限最短的算，换成哪个都能用。 */
export const SEGMENT_LIMITS = segmentLimitsOf(MINIMAX_H3);

/** 平均每段生成几个候选才选定。 */
const CANDIDATES = 3;
/** H3 选用后的 2K 版每秒 0.3 元。还没有接入，所以先写在这里，依据见 docs/design.md。 */
const UPSCALE_CENTS_PER_SECOND = 30;
/** 按现在能用的图片模型里最贵的算。画面稿还没有接入，也先按它算。 */
const IMAGE_CENTS = Math.max(
  ...IMAGE_MODELS.map(({ operations }) =>
    Math.max(operations.sheet?.cents ?? 0, operations.place?.cents ?? 0),
  ),
);
/** 每张定稿图、画面稿平均出几次才满意。 */
const IMAGE_TRIES = 2;

/** 确认之前，按作品默认的视频模型和生成方式，先估计整集要花多少。只是估计，提交时另有报价。 */
export function estimateEpisode(
  source: ScriptSource,
  content: BreakdownContent,
  { videoModel, videoMode }: { videoModel: VideoModel; videoMode: VideoMode },
): EpisodeEstimate {
  const { minSeconds, maxSeconds } = videoModel.capabilities;
  const spec = modeOf(videoModel, videoMode);
  const lengths = content.scenes
    .flatMap((scene) => groupSegments(scene.shots, segmentLimitsOf(videoModel)))
    .map((shots) => {
      const total = shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000;
      return Math.min(maxSeconds, Math.max(minSeconds, Math.ceil(total)));
    });
  const video = lengths.reduce(
    (sum, seconds) => sum + spec.cents({ seconds, images: 0 }) * CANDIDATES,
    0,
  );
  const seconds = lengths.reduce((sum, one) => sum + one, 0);
  const speech = linesOf(content).reduce(
    (sum, line) => sum + SPEECH_28_HD.cents(SPEECH_28_HD.characters(lineText(source, line))),
    0,
  );
  // 每个角色一套三视图，三张画在一起，按一张收费；每个地点一张，每个镜头一张画面稿。
  const images = content.characters.length + locationsOf(content).length + shotsOf(content).length;
  const parts = [
    {
      label: `视频候选，${videoModel.label}（${VIDEO_MODE_LABELS[spec.mode]}），平均每段 ${CANDIDATES} 个`,
      cents: video,
    },
    // 有的模型直接出成片的清晰度，不用再生成一次。
    ...(videoModel.upscale === null
      ? []
      : [{ label: '选用后的 2K 版', cents: seconds * UPSCALE_CENTS_PER_SECOND }]),
    { label: '定稿图和画面稿', cents: images * IMAGE_TRIES * IMAGE_CENTS },
    { label: '配音', cents: speech },
  ];
  return { cents: parts.reduce((sum, part) => sum + part.cents, 0), parts };
}
