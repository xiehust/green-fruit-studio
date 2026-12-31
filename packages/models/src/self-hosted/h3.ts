import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { MediaStore } from '@green-fruit/media';
import type { AspectRatio } from '@green-fruit/shared';
import { FRAME_RATE, filmedFrames, SELF_HOSTED_FASTH3, SELF_HOSTED_H3 } from '../self-hosted-h3.ts';
import { RejectedError, type VideoSubmission } from '../video.ts';
import { imageName, toMultipart } from './files.ts';
import type { VideoKit } from './vendor.ts';
import { type Weights, weightsOf } from './weights.ts';

const SIZES: Record<AspectRatio, string> = { '16:9': '1344x768', '9:16': '768x1344' };

/** 接在中文后面写。 */
const NAMES: Record<Weights, string> = {
  fast: ' FastH3（草稿）',
  full: '原版 H3（定稿）',
};
const CHOICES: Record<Weights, string> = {
  fast: SELF_HOSTED_FASTH3.label,
  full: SELF_HOSTED_H3.label,
};

const WRONG = {
  image: '机器上是出图的 H3-Image，不是做视频的 H3，请核对地址',
  other: '机器上的模型不是 H3，请核对地址',
};

/** 机器上的和要用的对不上时，说明原因。认不出来的不说。 */
export function describeMismatch(wanted: Weights, names: readonly string[]): string | null {
  const found = weightsOf(names);
  if (found === null || found === wanted) return null;
  if (found === 'image' || found === 'other') return WRONG[found];
  return `机器上现在是${NAMES[found]}，这里选的是“${CHOICES[wanted]}”。请改选“${CHOICES[found]}”，或者在机器上换成${NAMES[wanted]}`;
}

/** 只有原版能重做声音。认不出来的不拦。 */
export function describeRedoMismatch(names: readonly string[]): string | null {
  const found = weightsOf(names);
  if (found === 'image' || found === 'other') return WRONG[found];
  return found === 'fast'
    ? '机器上现在是 FastH3（草稿），补声音要用原版 H3。换成原版之后会接着做'
    : null;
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
  return { ok: true, message: `能连上，机器上是${NAMES[found]}，生成时选“${CHOICES[found]}”` };
};

const kit = (weights: Weights): VideoKit => ({
  model: weights === 'fast' ? SELF_HOSTED_FASTH3.model : SELF_HOSTED_H3.model,
  toForm: (media, submission) => toForm(media, submission, weights),
  // seconds 不是请求的那个，没有写时总是 4，不能用。
  readSeconds: ({ duration_s: seconds, num_frames: frames }) =>
    Number(seconds ?? undefined) || Number(frames ?? undefined) / FRAME_RATE,
  judge,
  mismatch: (names) => describeMismatch(weights, names),
  ...(weights === 'full' ? { redoMismatch: describeRedoMismatch } : {}),
});
/** 自己部署的 MiniMax H3，两种权重接口一样。依据见 docs/research/minimax-h3-self-hosted.md。 */
export const FASTH3_KIT = kit('fast');
export const H3_KIT = kit('full');

/** 遮罩的一格管这么多像素。 */
const MASK_CELL = 64;
/**
 * 锁住第一帧的遮罩：0 是保留，1 是重做。分两片，第一片管开头那一帧，第二片管后面全部，每片是画面的几行几格。只在横屏的机器
 * 上试过，竖屏照同样的道理换了行和格。
 */
function holdFirst(aspectRatio: AspectRatio): number[][][] {
  const [width = 0, height = 0] = SIZES[aspectRatio].split('x').map(Number);
  return [0, 1].map((value) =>
    Array.from({ length: height / MASK_CELL }, () =>
      Array.from({ length: width / MASK_CELL }, () => value),
    ),
  );
}

/** 建任务的表单。参考图的先后就是提示词里 <Picture 1>、<Picture 2> 的先后，白模是 <Video 1>。 */
async function toForm(
  media: MediaStore,
  submission: VideoSubmission,
  weights: Weights,
): Promise<Blob> {
  if (submission.redo) return toRedoForm(media, submission, submission.redo, weights);
  const { prompt, durationSeconds, aspectRatio, files, seed } = submission;
  const images = files.filter(({ role }) => role === 'reference_image');
  const videos = files.filter(({ role }) => role === 'reference_video');
  const [start] = files.filter(({ role }) => role === 'source_video');
  // 锁住的配音，或者只照着音色说的标准音，放在同一个字段里，靠写不写 audio_mode 分开。
  const [source, ...rest] = files.filter(({ role }) => role.endsWith('_audio'));
  const count = images.length + videos.length + (source ? 1 : 0) + (start ? 1 : 0);
  if (count !== files.length || rest.length > 0) {
    throw new RejectedError('自部署的 H3 现在只用参考图、白模和一段声音');
  }
  if (images.length === 0) throw new RejectedError('自部署的 H3 至少要有一张参考图');
  if (start && weights === 'fast') {
    throw new RejectedError('草稿的 H3 还不能从开场图开始拍，请换成原版');
  }
  // 录音是普通的文字字段，不是文件，最多 1 MB，见 self-hosted-h3.ts 的 sampleRate。
  const sound = source && (await readFile(media.localPath(source.mediaId), 'base64'));
  const fields: Record<string, string> = {
    prompt,
    size: SIZES[aspectRatio],
    fps: String(FRAME_RATE),
    // FastH3 只能走 8 步，flow_shift 也是固定的，写成别的会被拒绝，所以不写。
    ...(weights === 'fast'
      ? { num_inference_steps: '8' }
      : { num_inference_steps: '50', flow_shift: '12' }),
    ...(seed === undefined ? {} : { seed: String(seed) }),
    // 静止视频有几帧，就要做几帧，所以直接写帧数。
    ...(start ? { num_frames: String(filmedFrames(durationSeconds).frames) } : {}),
    extra_params: JSON.stringify({
      ...{ task: 'ref2va', ...(start ? {} : { duration: durationSeconds }), audio_flow_shift: 3 },
      ...(source?.role === 'source_audio' ? { audio_mode: 'lock_source' } : {}),
    }),
    ...(sound
      ? { audio_reference: JSON.stringify({ audio_url: `data:audio/wav;base64,${sound}` }) }
      : {}),
  };
  // 服务器按类型分开编号，各按上传的先后。
  const open = ({ mediaId, contentType: type }: VideoSubmission['files'][number]) =>
    openAsBlob(media.localPath(mediaId), { type });
  const uploads = [...images, ...videos].map(async (file, index) => ({
    field: 'input_references',
    name: imageName(index, file),
    blob: await open(file),
  }));
  return toMultipart(fields, [
    ...(await Promise.all(uploads)),
    ...(start
      ? [
          { field: 'source_video', name: 'source.mp4', blob: await open(start) },
          {
            field: 'video_noise_mask',
            name: 'video-mask.json',
            blob: new Blob([JSON.stringify(holdFirst(aspectRatio))], { type: 'application/json' }),
          },
        ]
      : []),
  ]);
}

/** 重做声音、照标准音重说都走 30 步：真的比过，现场声听不出差别，台词的字和音色也够准，少用约四成的时间。 */
const REDO_STEPS = 30;
/** 声音的格子，每秒这么多格。 */
const SOUND_STEPS_PER_SECOND = 40;

/**
 * 给拍好的视频重做声音。遮罩里 0 是保留、1 是重做，都要当成文件传。不能和锁录音一起用。
 *
 * 照标准音重说时整条都重做，标准音和锁录音时放在同一个字段里，只是不写 audio_mode。
 */
async function toRedoForm(
  media: MediaStore,
  { prompt, aspectRatio, files, seed }: VideoSubmission,
  { video, frames, kept, voice }: NonNullable<VideoSubmission['redo']>,
  weights: Weights,
): Promise<Blob> {
  if (weights === 'fast') throw new RejectedError('草稿的 H3 还不能补现场声，请换成原版');
  const steps = Math.round((frames * SOUND_STEPS_PER_SECOND) / FRAME_RATE);
  const sound = Array.from({ length: steps }, (_, index) => {
    const atMs = ((index + 0.5) * 1000) / SOUND_STEPS_PER_SECOND;
    return kept.some(({ startMs, endMs }) => startMs <= atMs && atMs <= endMs) ? 0 : 1;
  });
  // 标准音是普通的文字字段，最多 1 MB：32 kHz 的 10 秒约 0.85 MB。
  const reference = voice && (await readFile(media.localPath(voice.mediaId), 'base64'));
  const json = (value: unknown) => new Blob([JSON.stringify(value)], { type: 'application/json' });
  const open = ({ mediaId, contentType: type }: VideoSubmission['files'][number]) =>
    openAsBlob(media.localPath(mediaId), { type });
  return toMultipart(
    {
      ...{ prompt, size: SIZES[aspectRatio], fps: String(FRAME_RATE), num_frames: String(frames) },
      ...{ num_inference_steps: String(REDO_STEPS), flow_shift: '12' },
      ...(seed === undefined ? {} : { seed: String(seed) }),
      extra_params: JSON.stringify({ task: 'ref2va', audio_flow_shift: 3 }),
      ...(reference
        ? {
            audio_reference: JSON.stringify({ audio_url: `data:audio/wav;base64,${reference}` }),
          }
        : {}),
    },
    [
      ...(await Promise.all(
        files.map(async (file, index) => ({
          field: 'input_references',
          name: imageName(index, file),
          blob: await open(file),
        })),
      )),
      { field: 'source_video', name: 'source.mp4', blob: await open(video) },
      { field: 'video_noise_mask', name: 'video-mask.json', blob: json(0) },
      { field: 'audio_noise_mask', name: 'audio-mask.json', blob: json(voice ? 1 : sound) },
    ],
  );
}
