/** 做视频的 H3 是哪一种权重。fast 是 FastH3，full 是原版。 */
export type Weights = 'fast' | 'full';

/**
 * 从模型的名称认出是哪一种：image 是出图的那个，other 是认得出不是 H3 的。名称是部署时的路径，可以随便起，所以
 * 认不出来时是 null，照主人选的来。
 */
export function weightsOf(names: readonly string[]): Weights | 'image' | 'other' | null {
  const is = (pattern: RegExp) => names.some((name) => pattern.test(name));
  if (is(/h3-?_?image/i)) return 'image';
  if (is(/fast.*h3|h3.*fast/i)) return 'fast';
  // 原版的权重按任务分目录，做视频的这一份叫 Ref2VA。
  if (is(/mini-?max-?_?h3|h3.*ref2va/i)) return 'full';
  if (names.length === 0 || is(/h3/i)) return null;
  return is(/magi|wan|qwen|hunyuan|ltx|flux/i) ? 'other' : null;
}
