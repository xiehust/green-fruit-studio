import type { StandingSource } from '@green-fruit/shared';
import type { SegmentSnapshot } from './snapshot.ts';
import type { VideoModel } from './video.ts';

/**
 * 现在拍这一段的话，开场谁站哪里靠什么告诉视频模型。segment 是真的要拍的那一份，见 snapshotToFilm。
 *
 * 每种模型的写法不一样，所以不照规则猜，真的拼一次提示词看：带没带白模，去掉“开场站位”之后提示词变不变。
 */
export function standingSourceOf(
  model: Pick<VideoModel, 'prepare'>,
  segment: SegmentSnapshot,
): StandingSource {
  if (segment.opening) return 'opening';
  const { prompt, materials } = model.prepare(segment).request;
  if (materials.some(({ kind }) => kind === 'video')) return 'previz';
  if (!segment.blocking.trim()) return 'empty';
  const without = model.prepare({ ...segment, blocking: '' }).request.prompt;
  return without === prompt ? 'english' : 'text';
}
