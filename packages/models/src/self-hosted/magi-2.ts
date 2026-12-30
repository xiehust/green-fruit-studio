import { openAsBlob } from 'node:fs';
import type { MediaStore } from '@green-fruit/media';
import type { AspectRatio } from '@green-fruit/shared';
import { FormData } from 'undici';
import { SELF_HOSTED_MAGI_2 } from '../self-hosted-magi-2.ts';
import { type MaterialFile, RejectedError, type VideoSubmission } from '../video.ts';
import { imageName } from './files.ts';
import type { VideoKit } from './vendor.ts';

const SIZES: Record<AspectRatio, string> = { '16:9': '1280x720', '9:16': '720x1280' };
const FRAME_RATE = 25;
const STEPS = 16;

/** 自己部署的 MAGI-2。依据见 docs/research/magi-2-self-hosted.md。 */
export const MAGI_2_KIT: VideoKit = {
  model: SELF_HOSTED_MAGI_2.model,
  toForm,
  // 时长是请求时写的那个，不是文件实际的，所以能和请求的对上。
  readSeconds: ({ seconds }) => Number(seconds),
  judge: (names) =>
    names.some((name) => /magi-?2\b/i.test(name))
      ? { ok: true, message: '能连上，机器上有 MAGI-2' }
      : { ok: false, message: '能连上，但机器上的模型不是 MAGI-2，请核对地址' },
};

/**
 * 建任务的表单。reference_groups 的先后就是提示词里 ref_1、ref_2 的先后，图片在前，声音在后。服务器从 0 开始、按种类
 * 各数各的。
 */
async function toForm(
  media: MediaStore,
  { prompt, durationSeconds, aspectRatio, files, seed }: VideoSubmission,
): Promise<FormData> {
  const of = (role: MaterialFile['role']) => files.filter((file) => file.role === role);
  const images = of('reference_image');
  const voices = of('reference_audio');
  const [source, ...rest] = of('source_audio');
  if (images.length + voices.length + (source ? 1 : 0) !== files.length || rest.length > 0) {
    throw new RejectedError('自部署的 MAGI-2 现在只用参考图和配音');
  }
  const form = new FormData();
  const append = async (field: string, name: string, { mediaId, contentType }: MaterialFile) =>
    form.append(field, await openAsBlob(media.localPath(mediaId), { type: contentType }), name);

  const fields: Record<string, string> = {
    prompt,
    seconds: String(durationSeconds),
    size: SIZES[aspectRatio],
    fps: String(FRAME_RATE),
    num_inference_steps: String(STEPS),
    ...(seed === undefined ? {} : { seed: String(seed) }),
    extra_params: JSON.stringify({
      // 只有一张图时，不写就会被当成开头的第一帧。
      first_frame: false,
      reference_groups: [
        ...images.map((_, image) => ({ image })),
        ...voices.map((_, audio) => ({ audio })),
      ],
    }),
  };
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const [index, file] of images.entries()) {
    await append('input_references', imageName(index, file), file);
  }
  for (const [index, file] of voices.entries()) {
    await append('input_references', `voice-${index + 1}.wav`, file);
  }
  if (source) {
    await append('source_audio', 'dialogue.wav', source);
    // 0 是一个字也不改。
    form.append('audio_noise_mask', new Blob(['0'], { type: 'application/json' }), 'keep.json');
  }
  return form;
}
