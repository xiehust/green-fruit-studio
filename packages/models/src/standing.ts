import type { StandingSource } from '@green-fruit/shared';
import type { SegmentSnapshot } from './snapshot.ts';
import type { VideoModel } from './video.ts';

/**
 * 现在拍这一段的话，开场谁站哪里靠什么告诉视频模型。segment 是真的要拍的那一份，见 snapshotToFilm。
 *
 * 每种模型的写法不一样，所以不照规则猜，真的拼一次提示词看：带没带白模，去掉“开场站位”之后提示词变不变，英文的拍摄说明
 * 用上了没有。inEnglish 是用了英文的镜头：英文里通常写着站位，所以“开场站位”空着，不等于没有告诉模型。
 */
export function readStanding(
  model: Pick<VideoModel, 'prepare'>,
  segment: SegmentSnapshot,
): { source: StandingSource; inEnglish: string[] } {
  if (segment.opening) return { source: 'opening', inEnglish: [] };
  const { request, inEnglish } = model.prepare(segment);
  const sourceOf = (): StandingSource => {
    if (request.materials.some(({ kind }) => kind === 'video')) return 'previz';
    // “开场站位”只说第一个镜头，所以看它的英文。
    const usesEnglish = segment.shots[0] !== undefined && inEnglish.includes(segment.shots[0].id);
    if (!segment.blocking.trim()) return usesEnglish ? 'englishOnly' : 'empty';
    const without = model.prepare({ ...segment, blocking: '' }).request.prompt;
    if (without === request.prompt) return 'english';
    return usesEnglish ? 'textAndEnglish' : 'text';
  };
  return { source: sourceOf(), inEnglish };
}
