import { execFile } from 'node:child_process';
import type { AudioContentType, VideoContentType } from '@green-fruit/shared';

/** 每次调用最多这么久，避免坏文件让 FFmpeg 一直运行。 */
const TIMEOUT_MS = 5 * 60 * 1000;

/** 直接传参数，不经过 shell。只许读写本机文件，文件内容里写的网址不会被打开。 */
function run(command: 'ffmpeg' | 'ffprobe', args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024, ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        reject(new Error(`${command} 失败：${stderr.trim().slice(-500)}`, { cause: error }));
      },
    );
  });
}

/** 写出一个新文件。output 不能已经存在。 */
export async function runFfmpeg(
  args: string[],
  output: string,
  signal?: AbortSignal,
): Promise<void> {
  const common = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n'];
  await run('ffmpeg', [...common, ...args, output], signal);
}

/** 启动时确认能用，不要等到生成时才发现没有安装。 */
export async function requireFfmpeg(): Promise<void> {
  try {
    await run('ffmpeg', ['-version']);
    await run('ffprobe', ['-version']);
  } catch (error) {
    throw new Error('找不到 FFmpeg。请先安装，确认 ffmpeg 和 ffprobe 命令能用', { cause: error });
  }
}

export type AudioVideoInfo =
  | { contentType: AudioContentType; durationMs: number; width: null; height: null }
  | { contentType: VideoContentType; durationMs: number; width: number; height: number };

/** 音频或视频不能用。message 可以直接显示给用户。 */
export class UnsuitableMediaError extends Error {}

/** 文件自己写的时长、厂商说的时长和真正能播放的时长，相差不能超过这么多。 */
const DURATION_TOLERANCE_MS = 500;

/**
 * 按内容判断是不是能用的音频或视频，读出真实时长和画面尺寸。不看文件名和厂商说的类型。
 *
 * 会从头到尾解码一遍：只下载了一半的文件，开头写的时长仍然是完整的，不解码看不出来。
 * expectedMs 是厂商说的时长，给了就一起核对。
 */
export async function inspectAudioVideo(
  path: string,
  expectedMs?: number,
): Promise<AudioVideoInfo> {
  const info = await readInfo(path);
  const playableMs = await decode(path);
  for (const [name, duration] of [
    ['文件自己写的', info.durationMs],
    ['厂商说的', expectedMs ?? playableMs],
  ] as const) {
    if (Math.abs(duration - playableMs) > DURATION_TOLERANCE_MS) {
      throw new UnsuitableMediaError(
        `文件不完整：能播放 ${playableMs / 1000} 秒，${name}是 ${duration / 1000} 秒`,
      );
    }
  }
  return info;
}

/** 完整解码一遍，返回真正能播放多久。中间有任何损坏都报错。 */
async function decode(path: string): Promise<number> {
  const output = await run('ffmpeg', [
    ...['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode'],
    ...['-protocol_whitelist', 'file', '-i', path, '-map', '0:v?', '-map', '0:a?'],
    ...['-f', 'null', '-progress', 'pipe:1', '-'],
  ]).catch((error) => {
    throw new UnsuitableMediaError('文件不完整或已损坏，不能从头播放到尾', { cause: error });
  });
  const last = [...output.matchAll(/^out_time_us=(\d+)$/gm)].at(-1);
  return Math.round(Number(last?.[1] ?? 0) / 1000);
}

async function readInfo(path: string): Promise<AudioVideoInfo> {
  const output = await run('ffprobe', [
    ...['-v', 'error', '-protocol_whitelist', 'file', '-of', 'json'],
    ...['-show_entries', 'format=format_name,duration:stream=codec_type,width,height'],
    ...['-i', path],
  ]).catch((error) => {
    throw new UnsuitableMediaError('文件不完整，或者不是能识别的音频、视频', { cause: error });
  });
  const { format, streams = [] } = JSON.parse(output) as {
    format?: { format_name?: string; duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const names = (format?.format_name ?? '').split(',');
  const durationMs = Math.round(Number(format?.duration) * 1000);
  if (!(durationMs > 0)) throw new UnsuitableMediaError('读不出音频或视频的时长');

  const video = streams.find((stream) => stream.codec_type === 'video');
  if (names.includes('mp4') && video?.width && video.height) {
    const { width, height } = video;
    return { contentType: 'video/mp4', durationMs, width, height };
  }
  const audio = streams.some((stream) => stream.codec_type === 'audio');
  if (audio && names.includes('wav')) {
    return { contentType: 'audio/wav', durationMs, width: null, height: null };
  }
  if (audio && names.includes('mp3')) {
    return { contentType: 'audio/mpeg', durationMs, width: null, height: null };
  }
  throw new UnsuitableMediaError('只支持 MP4 视频，以及 WAV 和 MP3 音频');
}

/** 把几段配音按各自的开始时间排好，其余是静音，合成一条正好 totalMs 长的 WAV。 */
export async function mixSpeech(
  clips: { path: string; startMs: number }[],
  totalMs: number,
  output: string,
  signal?: AbortSignal,
): Promise<void> {
  const inputs = clips.flatMap(({ path }) => ['-protocol_whitelist', 'file', '-i', path]);
  const delayed = clips.map(
    ({ startMs }, index) =>
      `[${index}:a]aresample=48000,aformat=channel_layouts=mono,adelay=${startMs}[a${index}]`,
  );
  const labels = clips.map((_, index) => `[a${index}]`).join('');
  // normalize=0：默认会按路数把每一段都调小。
  const mixed = `${labels}amix=inputs=${clips.length}:normalize=0,apad,atrim=end_sample=${totalMs * 48}[out]`;
  await runFfmpeg(
    [
      ...inputs,
      ...['-filter_complex', [...delayed, mixed].join(';'), '-map', '[out]'],
      ...['-c:a', 'pcm_s16le', '-f', 'wav'],
    ],
    output,
    signal,
  );
}
