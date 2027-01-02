import { availableParallelism } from 'node:os';
import {
  type AspectRatio,
  FRAME_SIZES,
  VIDEO_IMPORT_FORMATS,
  VIDEO_IMPORT_LIMITS,
} from '@green-fruit/shared';
import {
  type AudioVideoInfo,
  DURATION_TOLERANCE_MS,
  incomplete,
  inspectAudioVideo,
  run,
  runFfmpeg,
  UnsuitableMediaError,
} from './audio-video.ts';

/*
 * 在别处做好的视频导进来，见 ADR 0038。文件不可信：只认四种容器，网址打不开，每次运行都有时限，附带的信息和别的数据流都
 * 不要。浏览器放得了的画面原样留下，不再压一遍；别的转成 H.264。
 */

/** FFmpeg 的名字：mov 管 MP4 和 MOV，matroska 管 MKV 和 WebM。别的连试都不试，例如会去读别的文件的播放列表。 */
const DEMUXERS = 'mov,matroska';
const INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', DEMUXERS];
/** 中途换成很大的画面也不解，免得占满内存。 */
const MAX_PIXELS = String(VIDEO_IMPORT_LIMITS.maxSide ** 2);

/** 画面原样留下时，长边最多这么多。更大的，预览和并排比较时会卡，导出也用不到。 */
const KEPT_SIDE = 2048;
/** 转换时长边缩到这么多，和导出的一样大。 */
const CONVERTED_SIDE = 1920;
const KEPT_PROFILES = /^(?:constrained baseline|baseline|main|high)$/i;
/** 常见的每秒几帧。帧数不固定的，定成最接近的一种。 */
const USUAL_RATES = [24_000 / 1001, 24, 25, 30_000 / 1001, 30, 50, 60_000 / 1001, 60];
const MAX_RATE = 60;
/** 每一帧的间隔差到这么多帧以内，算是固定的。 */
const STEADY = 0.1;
/** 用一半的处理器，另一半留给网页和别的任务。 */
const THREADS = String(Math.max(1, Math.min(16, Math.floor(availableParallelism() / 2))));

export type ImportedInfo = Extract<AudioVideoInfo, { width: number }> & {
  /** 每秒几帧。 */
  frameRate: number;
  /** 画面原样留下，没有重新编码。 */
  isOriginal: boolean;
};

const AGAIN = '请重新导出成 MP4（H.264）再试';
const minutes = (ms: number) => `${ms / 60_000} 分钟`;

/** 核对一个视频，存成干净的 MP4，返回存下的是什么样。不能用的抛 UnsuitableMediaError，写明哪里不对。 */
export async function convertVideo(
  path: string,
  output: string,
  { aspectRatio, signal }: { aspectRatio: AspectRatio; signal?: AbortSignal | undefined },
): Promise<ImportedInfo> {
  const source = await probe(path, signal);
  checkShape(source, aspectRatio);
  checkLength(source.durationMs);
  const timing = await readTiming(path, source, signal);
  const isOriginal = canKeep(source, timing);
  const { frameRate } = timing;
  const seconds = String(timing.lengthMs / 1000);
  await runFfmpeg(
    [
      // 中间有损坏的不收，不然会停在某一帧上，放到那里才发现。
      ...['-xerror', '-err_detect', 'explode', '-max_pixels', MAX_PIXELS],
      ...[...INPUT, '-i', path],
      ...['-map', `0:${source.index}`, '-map', '0:a:0?', '-sn', '-dn'],
      ...['-map_metadata', '-1', '-map_chapters', '-1'],
      ...(isOriginal ? ['-c:v', 'copy'] : encodeAs(source, timing)),
      // 声音比画面长的裁掉，开头晚的前面补静音，两边的时间才一样。
      ...['-af', 'aresample=48000:async=1:first_pts=0', '-ac', '2', '-c:a', 'aac', '-b:a', '192k'],
      ...['-t', seconds, '-movflags', '+faststart', '-f', 'mp4'],
    ],
    output,
    signal,
  ).catch((error) => {
    if (signal?.aborted) throw error;
    throw new UnsuitableMediaError(whyFailed(error), { cause: error });
  });
  const info = await inspectAudioVideo(output);
  if (info.contentType !== 'video/mp4') throw new UnsuitableMediaError(`里面没有画面。${AGAIN}`);
  // 只比画面：声音比画面长的，本来就裁掉了。
  const writtenMs = source.pictureMs ?? info.durationMs;
  if (writtenMs - info.durationMs > DURATION_TOLERANCE_MS) {
    const { message } = incomplete('文件自己写的', Math.round(writtenMs), info.durationMs);
    throw new UnsuitableMediaError(`${message}。${AGAIN}`);
  }
  checkLength(info.durationMs);
  return { ...info, frameRate: Math.round(frameRate * 1000) / 1000, isOriginal };
}

function whyFailed(error: unknown): string {
  const { cause } = error as { cause?: { killed?: boolean } };
  return cause?.killed
    ? `转换用了太久，没有做完。请先缩小到 1080p，导出成 MP4（H.264）再试`
    : `视频不完整或已损坏，不能从头播放到尾。${AGAIN}`;
}

interface Source {
  /** 画面是文件里的第几条。 */
  index: number;
  codec: string;
  profile: string;
  pixels: string;
  /** 转正、把像素拉成方的之后有多大。 */
  width: number;
  height: number;
  /** 画面存的时候是横着放、要转的。 */
  isTurned: boolean;
  /** 一个像素不是方的。 */
  isStretched: boolean;
  isInterlaced: boolean;
  durationMs: number;
  /** 里面最早的一条从第几秒开始。画面比声音晚的，晚多少从这里算。 */
  startSeconds: number;
  /** 文件写的画面有多长。没有写时为 null。 */
  pictureMs: number | null;
}

interface ProbedStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  field_order?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
  duration?: string;
  tags?: { DURATION?: string };
}

/** 只看开头写的。 */
async function probe(path: string, signal: AbortSignal | undefined): Promise<Source> {
  const shown =
    'stream=index,codec_type,codec_name,profile,pix_fmt,width,height,sample_aspect_ratio,field_order,duration';
  const output = await run(
    'ffprobe',
    [
      ...['-v', 'error', '-of', 'json', '-show_entries'],
      `format=duration,start_time:${shown}:stream_disposition=attached_pic:stream_side_data=rotation:stream_tags=DURATION`,
      ...[...INPUT, '-i', path],
    ],
    signal,
  ).catch((error) => {
    if (signal?.aborted) throw error;
    throw new UnsuitableMediaError(
      `不是能识别的视频，或者文件不完整。请用 ${VIDEO_IMPORT_FORMATS}`,
      {
        cause: error,
      },
    );
  });
  const { format, streams = [] } = JSON.parse(output) as {
    format?: { duration?: string; start_time?: string };
    streams?: ProbedStream[];
  };
  // 音乐软件导出的 M4A 会带一张封面，那不算画面。
  const video = streams.find(
    (one) => one.codec_type === 'video' && one.disposition?.attached_pic !== 1,
  );
  if (!video?.width || !video.height) {
    const hasSound = streams.some((one) => one.codec_type === 'audio');
    const what = hasSound ? '这个文件只有声音，没有画面' : '这个文件里没有画面';
    throw new UnsuitableMediaError(`${what}。请用 ${VIDEO_IMPORT_FORMATS} 的视频`);
  }
  const [across = 1, down = 1] = (video.sample_aspect_ratio ?? '1:1').split(':').map(Number);
  const stretch = across > 0 && down > 0 ? across / down : 1;
  const rotation = video.side_data_list?.find((one) => one.rotation !== undefined)?.rotation ?? 0;
  const isSideways = Math.abs(rotation) % 180 === 90;
  const [wide, tall] = [Math.round(video.width * stretch), video.height];
  return {
    index: video.index,
    codec: video.codec_name ?? '',
    profile: video.profile ?? '',
    pixels: video.pix_fmt ?? '',
    width: isSideways ? tall : wide,
    height: isSideways ? wide : tall,
    isTurned: rotation % 360 !== 0,
    isStretched: Math.abs(stretch - 1) > 0.001,
    isInterlaced: !['progressive', 'unknown', undefined].includes(video.field_order),
    durationMs: Number(format?.duration ?? 0) * 1000,
    startSeconds: Number(format?.start_time) || 0,
    pictureMs: pictureLength(video),
  };
}

/** MKV 和 WebM 把它写成 00:00:02.000000000，放在标签里。 */
function pictureLength({ duration, tags }: ProbedStream): number | null {
  if (Number(duration) > 0) return Number(duration) * 1000;
  const [hours, minute, second] = (tags?.DURATION ?? '').split(':').map(Number);
  const ms = ((hours ?? 0) * 3600 + (minute ?? 0) * 60 + (second ?? 0)) * 1000;
  return ms > 0 ? ms : null;
}

const describeShape = (width: number, height: number) =>
  width === height ? '方的' : width > height ? '横的' : '竖的';

function checkShape({ width, height }: Source, aspectRatio: AspectRatio) {
  const { minSide, maxSide } = VIDEO_IMPORT_LIMITS;
  const size = `${width}×${height}`;
  if (Math.min(width, height) < minSide) {
    throw new UnsuitableMediaError(`画面太小（${size}），短边至少要 ${minSide} 像素`);
  }
  if (Math.max(width, height) > maxSide) {
    throw new UnsuitableMediaError(`画面太大（${size}），长边最多 ${maxSide} 像素。请先缩小再导入`);
  }
  const wanted = FRAME_SIZES[aspectRatio];
  const shape = describeShape(wanted.width, wanted.height);
  if (describeShape(width, height) !== shape) {
    throw new UnsuitableMediaError(
      `这部作品是${shape}（${aspectRatio}），这个视频是${describeShape(width, height)}（${size}）。请用${shape}`,
    );
  }
}

function checkLength(durationMs: number) {
  const { minMs, maxMs } = VIDEO_IMPORT_LIMITS;
  if (!(durationMs > 0)) throw new UnsuitableMediaError(`读不出视频有多长。${AGAIN}`);
  if (durationMs < minMs) throw new UnsuitableMediaError('视频太短，里面几乎没有内容');
  if (durationMs > maxMs + DURATION_TOLERANCE_MS) {
    throw new UnsuitableMediaError(
      `视频太长（${Math.round(durationMs / 1000)} 秒），一个镜头最多 ${minutes(maxMs)}。请先剪好这个镜头再导入`,
    );
  }
}

interface Timing {
  frameRate: number;
  /** 每一帧的间隔都一样。 */
  isSteady: boolean;
  /** 第一帧从 0 开始。 */
  startsAtZero: boolean;
  /** 画面比声音晚出来多少。不到一帧的是声音编码时多出来的一点，不算。 */
  leadMs: number;
  /** 从最早的一条开始，到画面放完。 */
  lengthMs: number;
}

/** 每一帧各在什么时候。开头写的每秒几帧不一定准，手机录的常常一会儿快一会儿慢。 */
async function readTiming(
  path: string,
  { index, startSeconds }: Pick<Source, 'index' | 'startSeconds'>,
  signal: AbortSignal | undefined,
): Promise<Timing> {
  const output = await run(
    'ffprobe',
    [
      ...['-v', 'error', '-select_streams', String(index), '-show_entries', 'packet=pts_time'],
      ...['-of', 'csv=p=0', ...INPUT, '-i', path],
    ],
    signal,
  ).catch((error) => {
    if (signal?.aborted) throw error;
    throw new UnsuitableMediaError(`视频不完整或已损坏。${AGAIN}`, { cause: error });
  });
  const times = output
    .split('\n')
    .map((line) => Number.parseFloat(line))
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  const [first = 0] = times;
  const last = times.at(-1) ?? 0;
  if (times.length < 2 || !(last > first)) {
    throw new UnsuitableMediaError(`里面只有一张画面，不是视频。${AGAIN}`);
  }
  const gap = (last - first) / (times.length - 1);
  const lead = first - startSeconds;
  const leadMs = lead < gap ? 0 : lead * 1000;
  const isSteady = times.every((time, at) => Math.abs(time - first - at * gap) < STEADY * gap);
  // 不固定的看最常见的间隔，不看平均：手机录的平常是 30 帧，暗的地方才慢下来。
  const gaps = times.slice(1).map((time, at) => time - (times[at] ?? 0));
  const usual = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] ?? gap;
  const measured = 1 / (isSteady ? gap : usual);
  // 有的容器把时间取整到毫秒，量出来会差一点点。
  const nearest = closest(measured);
  const isNear = Math.abs(nearest - measured) < nearest * 0.005;
  return {
    frameRate: isNear || !isSteady ? nearest : measured,
    isSteady,
    startsAtZero: Math.abs(first) < gap / 2 && leadMs === 0,
    leadMs,
    lengthMs: leadMs + (last - first + gap) * 1000,
  };
}

/** 各家浏览器都放得了、帧数也固定的，画面原样留下。 */
const canKeep = (source: Source, { isSteady, startsAtZero, frameRate }: Timing) =>
  source.codec === 'h264' &&
  KEPT_PROFILES.test(source.profile) &&
  source.pixels === 'yuv420p' &&
  !source.isTurned &&
  !source.isStretched &&
  !source.isInterlaced &&
  Math.max(source.width, source.height) <= KEPT_SIDE &&
  isSteady &&
  startsAtZero &&
  frameRate <= MAX_RATE + 0.1;

const closest = (frameRate: number) =>
  USUAL_RATES.reduce((best, one) =>
    Math.abs(one - frameRate) < Math.abs(best - frameRate) ? one : best,
  );

/** 转成 H.264。FFmpeg 自己会先转正。画面压得很轻，导出时还要再压一次。 */
function encodeAs({ width, height, isInterlaced }: Source, timing: Timing): string[] {
  const rate = Math.min(MAX_RATE, timing.frameRate);
  const late = Math.round((timing.leadMs / 1000) * rate);
  const scale = Math.min(1, CONVERTED_SIDE / Math.max(width, height));
  const even = (value: number) => 2 * Math.round((value * scale) / 2);
  const steps = [
    ...(isInterlaced ? ['yadif'] : []),
    `setpts=PTS-STARTPTS,fps=${rate}`,
    // 画面比声音晚出来的，前面用第一帧补上。只把画面挪到开头，嘴和声音就错开了。
    ...(late > 0 ? [`tpad=start=${late}:start_mode=clone`] : []),
    `scale=${even(width)}:${even(height)}:flags=lanczos:out_color_matrix=bt709:out_range=tv`,
    'setsar=1,format=yuv420p',
  ];
  return [
    ...['-vf', steps.join(','), '-c:v', 'libx264', '-preset', 'medium', '-crf', '16'],
    ...['-profile:v', 'high', '-threads', THREADS],
    ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'],
  ];
}
