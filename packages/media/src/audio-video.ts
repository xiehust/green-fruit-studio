import { execFile } from 'node:child_process';
import type { AudioContentType, VideoContentType } from '@green-fruit/shared';

/** 每次调用最多这么久，避免坏文件让 FFmpeg 一直运行。 */
const TIMEOUT_MS = 5 * 60 * 1000;

/** 只传运行程序需要的环境变量，不把数据库密码和主密钥交给外部程序。 */
const PASSED_VARIABLES = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LD_LIBRARY_PATH'];
const passedEnv = () =>
  Object.fromEntries(PASSED_VARIABLES.map((name) => [name, process.env[name]]));

/** 直接传参数，不经过 shell。只许读写本机文件，文件内容里写的网址不会被打开。 */
function run(command: 'ffmpeg' | 'ffprobe', args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        env: passedEnv(),
        ...(signal ? { signal } : {}),
      },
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

/** 文件自己写的时长、供应商说的时长和真正能播放的时长，相差不能超过这么多。 */
export const DURATION_TOLERANCE_MS = 500;

/**
 * 按内容判断是不是能用的音频或视频，读出真实时长和画面尺寸。不看文件名和供应商说的类型。
 *
 * 会从头到尾解码一遍：只下载了一半的文件，开头写的时长仍然是完整的，不解码看不出来。
 * expectedMs 是供应商说的时长，给了就一起核对。
 */
export async function inspectAudioVideo(
  path: string,
  expectedMs?: number,
  /** expectedMs 是谁说的，写在错误里。 */
  expectedBy = '供应商说的',
): Promise<AudioVideoInfo> {
  const { info, tracks } = await readInfo(path);
  if (!(info.durationMs > 0)) throw new UnsuitableMediaError('读不出音频或视频的时长');
  const played = await Promise.all(tracks.map(({ type }) => decode(path, type, true)));
  // 视频看画面，声音可以先结束。但每一条都要放到它自己写的长度。
  const playableMs = played[0] ?? 0;
  for (const [name, duration] of [
    ['文件自己写的', info.durationMs],
    [expectedBy, expectedMs ?? playableMs],
  ] as const) {
    if (Math.abs(duration - playableMs) > DURATION_TOLERANCE_MS) {
      throw incomplete(name, duration, playableMs);
    }
  }
  for (const [index, { type, durationMs }] of tracks.entries()) {
    const playable = played[index] ?? 0;
    if (durationMs - playable > DURATION_TOLERANCE_MS) {
      throw incomplete(type === 'v' ? '写明的画面' : '写明的声音', durationMs, playable);
    }
  }
  return info;
}

const incomplete = (name: string, duration: number, playable: number) =>
  new UnsuitableMediaError(
    `文件不完整：能播放 ${playable / 1000} 秒，${name}是 ${duration / 1000} 秒`,
  );

/**
 * 没有通过检查的文件，还能播放多少。只用来给人看或听，由人决定能不能用。
 * 完全打不开时返回 null。
 */
export async function describeAudioVideo(path: string): Promise<AudioVideoInfo | null> {
  try {
    const { info, tracks } = await readInfo(path);
    const played = await Promise.all(tracks.map(({ type }) => decode(path, type, false)));
    const durationMs = Math.max(...played);
    return durationMs > 0 ? { ...info, durationMs } : null;
  } catch (error) {
    if (error instanceof UnsuitableMediaError) return null;
    throw error;
  }
}

interface Track {
  type: 'v' | 'a';
  /** 文件写的这一条的时长，没有写时为 0。 */
  durationMs: number;
}

/** 完整解码画面或声音，返回真正能播放多久。strict 时中间有任何损坏都报错。 */
async function decode(path: string, type: Track['type'], strict: boolean): Promise<number> {
  const output = await run('ffmpeg', [
    ...['-hide_banner', '-nostdin', '-v', 'error'],
    ...(strict ? ['-xerror', '-err_detect', 'explode'] : []),
    ...['-protocol_whitelist', 'file', '-i', path, '-map', `0:${type}:0`],
    ...['-f', 'null', '-progress', 'pipe:1', '-'],
  ]).catch((error) => {
    throw new UnsuitableMediaError('文件不完整或已损坏，不能从头播放到尾', { cause: error });
  });
  const last = [...output.matchAll(/^out_time_us=(\d+)$/gm)].at(-1);
  return Math.round(Number(last?.[1] ?? 0) / 1000);
}

/** 只读文件开头写的内容，时长可能不对，也可能没有。 */
async function readInfo(path: string): Promise<{ info: AudioVideoInfo; tracks: Track[] }> {
  const output = await run('ffprobe', [
    ...['-v', 'error', '-protocol_whitelist', 'file', '-of', 'json'],
    ...['-show_entries', 'format=format_name,duration:stream=codec_type,width,height,duration'],
    ...['-i', path],
  ]).catch((error) => {
    throw new UnsuitableMediaError('文件不完整，或者不是能识别的音频、视频', { cause: error });
  });
  const { format, streams = [] } = JSON.parse(output) as {
    format?: { format_name?: string; duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[];
  };
  const names = (format?.format_name ?? '').split(',');
  const toMs = (seconds: string | undefined) => Math.round(Number(seconds ?? 0) * 1000) || 0;
  const durationMs = toMs(format?.duration);

  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const sound: Track[] = audio ? [{ type: 'a', durationMs: toMs(audio.duration) }] : [];
  if (names.includes('mp4') && video?.width && video.height) {
    const { width, height } = video;
    return {
      info: { contentType: 'video/mp4', durationMs, width, height },
      tracks: [{ type: 'v', durationMs: toMs(video.duration) }, ...sound],
    };
  }
  for (const [name, contentType] of [
    ['wav', 'audio/wav'],
    ['mp3', 'audio/mpeg'],
  ] as const) {
    if (audio && names.includes(name)) {
      return { info: { contentType, durationMs, width: null, height: null }, tracks: sound };
    }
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
