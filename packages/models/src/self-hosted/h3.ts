import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { MediaStore } from '@green-fruit/media';
import type { AspectRatio } from '@green-fruit/shared';
import { FormData } from 'undici';
import { FRAME_RATE, SELF_HOSTED_FASTH3, SELF_HOSTED_H3 } from '../self-hosted-h3.ts';
import { RejectedError, type VideoSubmission } from '../video.ts';
import { imageName } from './files.ts';
import type { VideoKit } from './vendor.ts';

const SIZES: Record<AspectRatio, string> = { '16:9': '1344x768', '9:16': '768x1344' };

/** 机器上是哪一种权重。fast 是 FastH3，full 是原版。 */
type Weights = 'fast' | 'full';
const NAMES: Record<Weights, string> = {
  fast: 'FastH3（草稿）',
  full: '原版 H3（定稿）',
};
const CHOICES: Record<Weights, string> = {
  fast: SELF_HOSTED_FASTH3.label,
  full: SELF_HOSTED_H3.label,
};

/**
 * 从模型的名称认出是哪一种：image 是出图的那个，other 是认得出不是 H3 的。名称是部署时的路径，可以随便起，所以
 * 认不出来时是 null，照主人选的来。
 */
export function weightsOf(names: readonly string[]): Weights | 'image' | 'other' | null {
  const is = (pattern: RegExp) => names.some((name) => pattern.test(name));
  if (is(/h3-?_?image/i)) return 'image';
  if (is(/fast.*h3|h3.*fast/i)) return 'fast';
  if (is(/mini-?max-?_?h3/i)) return 'full';
  if (names.length === 0 || is(/h3/i)) return null;
  return is(/magi|wan|qwen|hunyuan|ltx|flux/i) ? 'other' : null;
}

const WRONG = {
  image: '机器上是出图的 H3-Image，不是做视频的 H3，请核对地址',
  other: '机器上的模型不是 H3，请核对地址',
};

/** 机器上的和要用的对不上时，说明原因。认不出来的不说。 */
export function describeMismatch(wanted: Weights, names: readonly string[]): string | null {
  const found = weightsOf(names);
  if (found === null || found === wanted) return null;
  if (found === 'image' || found === 'other') return WRONG[found];
  return `机器上现在是 ${NAMES[found]}，这里选的是“${CHOICES[wanted]}”。请改选“${CHOICES[found]}”，或者在机器上换成 ${NAMES[wanted]}`;
}

const judge: VideoKit['judge'] = (names) => {
  const found = weightsOf(names);
  if (found === 'image' || found === 'other')
    return { ok: false, message: `能连上，但${WRONG[found]}` };
  if (found === null) {
    return {
      ok: true,
      message: `能连上，但从名称看不出是哪一种权重。生成时按机器上实际的选：FastH3 选“${CHOICES.fast}”，原版选“${CHOICES.full}”`,
    };
  }
  return { ok: true, message: `能连上，机器上是 ${NAMES[found]}，生成时选“${CHOICES[found]}”` };
};

const kit = (weights: Weights): VideoKit => ({
  model: weights === 'fast' ? SELF_HOSTED_FASTH3.model : SELF_HOSTED_H3.model,
  toForm: (media, submission) => toForm(media, submission, weights),
  // seconds 不是请求的那个，没有写时总是 4，不能用。
  readSeconds: ({ duration_s: seconds, num_frames: frames }) =>
    Number(seconds ?? undefined) || Number(frames ?? undefined) / FRAME_RATE,
  judge,
  mismatch: (names) => describeMismatch(weights, names),
});
/** 自己部署的 MiniMax H3，两种权重接口一样。依据见 docs/research/minimax-h3-self-hosted.md。 */
export const FASTH3_KIT = kit('fast');
export const H3_KIT = kit('full');

/** 建任务的表单。参考图的先后就是提示词里 <Picture 1>、<Picture 2> 的先后。 */
async function toForm(
  media: MediaStore,
  { prompt, durationSeconds, aspectRatio, files, seed }: VideoSubmission,
  weights: Weights,
): Promise<FormData> {
  const images = files.filter(({ role }) => role === 'reference_image');
  const [source, ...rest] = files.filter(({ role }) => role === 'source_audio');
  if (images.length + (source ? 1 : 0) !== files.length || rest.length > 0) {
    throw new RejectedError('自部署的 H3 现在只用参考图和配音');
  }
  if (images.length === 0) throw new RejectedError('自部署的 H3 至少要有一张参考图');
  const form = new FormData();
  const fields: Record<string, string> = {
    prompt,
    size: SIZES[aspectRatio],
    fps: String(FRAME_RATE),
    // FastH3 只能走 8 步，flow_shift 也是固定的，写成别的会被拒绝，所以不写。
    ...(weights === 'fast'
      ? { num_inference_steps: '8' }
      : { num_inference_steps: '50', flow_shift: '12' }),
    ...(seed === undefined ? {} : { seed: String(seed) }),
    extra_params: JSON.stringify({
      ...{ task: 'ref2va', duration: durationSeconds, audio_flow_shift: 3 },
      ...(source ? { audio_mode: 'lock_source' } : {}),
    }),
  };
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const [index, file] of images.entries()) {
    const blob = await openAsBlob(media.localPath(file.mediaId), { type: file.contentType });
    form.append('input_references', blob, imageName(index, file));
  }
  if (source) {
    // 普通的文字字段，不是文件，最多 1 MB，见 self-hosted-h3.ts 的 sampleRate。
    const sound = await readFile(media.localPath(source.mediaId), 'base64');
    form.append('audio_reference', JSON.stringify({ audio_url: `data:audio/wav;base64,${sound}` }));
  }
  return form;
}
