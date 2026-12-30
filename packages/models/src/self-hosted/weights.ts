/** 做视频的 H3 是哪一种权重。fast 是 FastH3，full 是原版。 */
export type Weights = 'fast' | 'full';

/** 原版的权重按任务分目录，做视频的这一份叫 Ref2VA。 */
const TASK_FOLDER = /^ref2va$/i;

/**
 * 名称是部署时的路径，前面的目录可以随便起，例如 /mnt/fast/MiniMax-H3，所以只看模型自己的那一段：最后一段，或者
 * 最后一段只是任务的目录时，连同它前面的一段。
 */
function modelIn(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) ?? '';
  return TASK_FOLDER.test(last) ? parts.slice(-2).join('/') : last;
}

/**
 * 从模型的名称认出是哪一种：image 是出图的那个，other 是认得出不是 H3 的。认不出来时是 null，照主人选的来。
 */
export function weightsOf(names: readonly string[]): Weights | 'image' | 'other' | null {
  const models = names.map(modelIn);
  const is = (pattern: RegExp) => models.some((model) => pattern.test(model));
  if (is(/h3[-_]?image/i)) return 'image';
  if (is(/fast[-_]?h3|h3[-_]?fast/i)) return 'fast';
  if (is(/mini-?max[-_]?h3|h3[-_/]ref2va/i)) return 'full';
  if (is(/h3/i)) return null;
  return is(/^(magi|wan|qwen|hunyuan|ltx|flux)/i) ? 'other' : null;
}
