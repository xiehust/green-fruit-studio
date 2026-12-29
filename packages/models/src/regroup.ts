import type { SegmentSnapshot } from './snapshot.ts';
import type { VideoModel } from './video.ts';

/** 一段要生成几秒：整数秒，在模型的上下限之内。时长还不合适时，按最接近的算，用来估价。 */
export const billedSeconds = (
  { capabilities: { minSeconds, maxSeconds } }: Pick<VideoModel, 'capabilities'>,
  durationMs: number,
): number => Math.min(maxSeconds, Math.max(minSeconds, Math.ceil(durationMs / 1000)));

/** 几个镜头能不能合成一段生成。返回改内容也解决不了的原因；时长不是整数之类能改好的不算。 */
export function checkMerged(
  { label, capabilities }: Pick<VideoModel, 'label' | 'capabilities'>,
  { shots, characters, location }: SegmentSnapshot,
): string[] {
  const { maxSeconds, maxImages } = capabilities;
  const total = shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000;
  const people = characters.filter(({ look }) => look).length;
  // 每个出场的人至少要有一张正面图，地点的全景排在最前面。
  const places = location.images.filter(({ purpose }) => purpose === 'wide').length;
  return [
    ...(total > maxSeconds ? [`合起来有 ${total} 秒，${label} 一次最多 ${maxSeconds} 秒`] : []),
    ...(places + people > maxImages
      ? [`合起来有 ${people} 个人出场，${label} 最多 ${maxImages} 张参考图，放不下全部人物`]
      : []),
  ];
}
