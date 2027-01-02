import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  type AudioContentType,
  MUSIC_FORMATS,
  MUSIC_LIMITS,
  RECORDING_FORMATS,
  RECORDING_LIMITS,
  type VideoContentType,
} from '@green-fruit/shared';

/** 每次调用最多这么久，避免坏文件让 FFmpeg 一直运行。 */
const TIMEOUT_MS = 5 * 60 * 1000;

/** 只传运行程序需要的环境变量，不把数据库密码和主密钥交给外部程序。 */
const PASSED_VARIABLES = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LD_LIBRARY_PATH'];
export const passedEnv = () =>
  Object.fromEntries(PASSED_VARIABLES.map((name) => [name, process.env[name]]));

/** 直接传参数，不经过 shell。只许读写本机文件，文件内容里写的网址不会被打开。 */
export function run(
  command: 'ffmpeg' | 'ffprobe',
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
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

/** 写出一个新文件。output 不能已经存在：FFmpeg 遇到时什么都不写，却说做好了，留下的可能是上次的半截，所以自己先查。 */
export async function runFfmpeg(
  args: string[],
  output: string,
  signal?: AbortSignal,
): Promise<void> {
  if (existsSync(output)) throw new Error('要写的文件已经有了');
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

export const incomplete = (name: string, duration: number, playable: number) =>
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
  { signal, sampleRate = 48_000 }: { signal?: AbortSignal; sampleRate?: number | undefined } = {},
): Promise<void> {
  const inputs = clips.flatMap(({ path }) => ['-protocol_whitelist', 'file', '-i', path]);
  const delayed = clips.map(
    ({ startMs }, index) =>
      `[${index}:a]aresample=${sampleRate},aformat=channel_layouts=mono,adelay=${startMs}[a${index}]`,
  );
  const labels = clips.map((_, index) => `[a${index}]`).join('');
  // normalize=0：默认会按路数把每一段都调小。
  const joined =
    clips.length > 0
      ? `${labels}amix=inputs=${clips.length}:normalize=0,apad`
      : // 一句都没有，就是一段静音。
        `anullsrc=r=${sampleRate}:cl=mono`;
  const mixed = `${joined},atrim=end_sample=${Math.round((totalMs * sampleRate) / 1000)}[out]`;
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

/** 只取声音，另存为 WAV，最多两个声道。从视频时间的 0 开始，声音开始得晚的前面补静音，所以两边的时间一样。没有声音时返回 false。 */
export async function extractSound(
  video: string,
  output: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const { tracks } = await readInfo(video);
  if (!tracks.some(({ type }) => type === 'a')) return false;
  await runFfmpeg(
    [
      ...['-protocol_whitelist', 'file', '-i', video, '-map', '0:a:0', '-map_metadata', '-1'],
      ...['-af', 'aresample=48000:async=1:first_pts=0'],
      // 一个声道的不分成两个，不然会变轻，见 readSamples。
      ...((await isMono(video)) ? [] : ['-ac', '2']),
      ...['-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-f', 'wav'],
    ],
    output,
    signal,
  );
  return true;
}

/** 把一张图做成静止的视频，正好这么多帧。给模型当第一帧用，所以几乎不压。 */
export const holdImage = (
  image: string,
  output: string,
  { width, height, fps, frames }: { width: number; height: number; fps: number; frames: number },
  signal?: AbortSignal,
): Promise<void> =>
  runFfmpeg(
    [
      ...['-protocol_whitelist', 'file', '-loop', '1', '-framerate', String(fps), '-i', image],
      ...['-frames:v', String(frames), '-vf', `scale=${width}:${height}:flags=lanczos,setsar=1`],
      ...['-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '10', '-pix_fmt', 'yuv420p'],
      ...['-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4'],
    ],
    output,
    signal,
  );

/** 画面压小，声音一点不动，帧数也一样。 */
export const shrinkVideo = (video: string, output: string, signal?: AbortSignal): Promise<void> =>
  runFfmpeg(
    [
      ...['-protocol_whitelist', 'file', '-i', video, '-map', '0:v:0', '-map', '0:a?'],
      ...['-c:v', 'libx264', '-preset', 'fast', '-crf', '24', '-pix_fmt', 'yuv420p'],
      ...['-fps_mode', 'passthrough', '-c:a', 'copy', '-map_metadata', '-1'],
      ...['-movflags', '+faststart', '-f', 'mp4'],
    ],
    output,
    signal,
  );

/** 取声音的一截，另存为 WAV。lengthMs 为 null 时到结尾。fadeMs 是两头渐入渐出多久，切在声音中间时用，不会“咔”一声。 */
export async function cutSound(
  path: string,
  output: string,
  { offsetMs, lengthMs, fadeMs }: { offsetMs: number; lengthMs: number | null; fadeMs: number },
  signal?: AbortSignal,
): Promise<void> {
  const [fade, length] = [fadeMs / 1000, (lengthMs ?? 0) / 1000];
  const edges =
    fadeMs > 0 && lengthMs !== null
      ? ['-af', `afade=t=in:d=${fade},afade=t=out:st=${Math.max(0, length - fade)}:d=${fade}`]
      : [];
  await runFfmpeg(
    [
      ...['-ss', String(offsetMs / 1000), ...(lengthMs === null ? [] : ['-t', String(length)])],
      ...['-protocol_whitelist', 'file', '-i', path, '-map', '0:a:0', '-map_metadata', '-1'],
      ...[...edges, '-c:a', 'pcm_s16le', '-fflags', '+bitexact', '-f', 'wav'],
    ],
    output,
    signal,
  );
}

/** 读出声音的采样，几个声道的交错放。cleans 是用来计算、不是用来听的，去掉很低的杂音。 */
export async function readSamples(
  path: string,
  rate: number,
  {
    signal,
    channels = 1,
    cleans = false,
  }: { signal?: AbortSignal | undefined; channels?: 1 | 2; cleans?: boolean } = {},
): Promise<Float32Array> {
  // FFmpeg 把一个声道分到两边时会变轻 3 分贝，浏览器不会，所以读一个声道，自己放到两边。
  const spreads = channels === 2 && (await isMono(path));
  const args = [
    ...['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-i', path],
    ...['-map', '0:a:0', ...(cleans ? ['-af', 'highpass=f=80'] : [])],
    ...['-ac', String(spreads ? 1 : channels), '-ar', String(rate)],
    ...['-f', 'f32le', 'pipe:1'],
  ];
  const bytes = await runForBytes(args, signal);
  const samples = new Float32Array(Uint8Array.from(bytes).buffer, 0, Math.floor(bytes.length / 4));
  if (!spreads) return samples;
  const both = new Float32Array(samples.length * 2);
  for (let index = 0; index < both.length; index += 1) both[index] = samples[index >> 1] ?? 0;
  return both;
}

/** 取视频里 atMs 那一刻的画面，JPEG。 */
export const takeFrame = (path: string, atMs: number, signal?: AbortSignal): Promise<Buffer> =>
  runForBytes(
    [
      ...['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file'],
      ...['-ss', String(atMs / 1000), '-i', path, '-map', '0:v:0', '-frames:v', '1'],
      ...['-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1'],
    ],
    signal,
  );

/** FFmpeg 写到标准输出的内容。 */
const runForBytes = (args: readonly string[], signal: AbortSignal | undefined): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const options = {
      timeout: TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
      env: passedEnv(),
      encoding: 'buffer' as const,
      ...(signal ? { signal } : {}),
    };
    execFile('ffmpeg', [...args], options, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const reason = stderr.toString().trim().slice(-500);
      reject(new Error(`ffmpeg 失败：${reason}`, { cause: error }));
    });
  });

/** 只有一个声道。 */
async function isMono(path: string): Promise<boolean> {
  const output = await run('ffprobe', [
    ...['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a:0'],
    ...['-show_entries', 'stream=channels', '-of', 'csv=p=0', '-i', path],
  ]);
  return Number.parseInt(output, 10) === 1;
}

/** 比这还轻，就几乎听不到。平常说话在 -35 到 -15 之间，没有录上声音的手机录音在 -60 以下。 */
const QUIET_LUFS = -50;

/**
 * 整段有多响，单位是 LUFS，按人耳听到的响度算，中间停顿不影响。input 是 FFmpeg 的输入。完全没有声音时为 null。
 */
export async function measureLoudness(
  input: readonly string[],
  signal?: AbortSignal,
): Promise<number | null> {
  const output = await run(
    'ffmpeg',
    [
      ...['-hide_banner', '-nostdin', '-v', 'error', ...input],
      // 每 0.4 秒量一次，很短的录音要补足长度才量得到。
      ...[
        '-af',
        'apad=whole_dur=1,ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=-',
      ],
      ...['-f', 'null', '-'],
    ],
    signal,
  );
  const last = [...output.matchAll(/^lavfi\.r128\.I=(.+)$/gm)].at(-1);
  const loudness = Number(last?.[1]);
  // 低于 -70 的一律算没有声音，这时量到的就是 -70。
  return loudness > -70 ? loudness : null;
}

/** 有没有听得到的声音。 */
async function isQuiet(path: string): Promise<boolean> {
  const loudness = await measureLoudness(['-protocol_whitelist', 'file', '-i', path]);
  return loudness === null || !(loudness > QUIET_LUFS);
}

/** 比这矮的，没有写明颜色时当作标清。 */
const HD_HEIGHT = 720;

/** 视频的画面：有多大、多长，和颜色是不是照标清的算法存的。长度不知道时为 null，大小不知道时为 0。 */
export async function probePicture(
  path: string,
): Promise<{ width: number; height: number; durationMs: number | null; usesOldColors: boolean }> {
  const output = await run('ffprobe', [
    ...['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0'],
    ...['-show_entries', 'stream=color_space,width,height,duration', '-of', 'json', '-i', path],
  ]);
  const { streams = [] } = JSON.parse(output) as {
    streams?: { color_space?: string; width?: number; height?: number; duration?: string }[];
  };
  const { color_space: colors = 'unknown', width = 0, height = 0, duration } = streams[0] ?? {};
  const seconds = Number(duration);
  // 没有写明的，浏览器看画面多高来猜，照它一样猜，不然导出的颜色和预览不一样。
  const isGuessedOld = colors === 'unknown' && height < HD_HEIGHT;
  return {
    ...{ width, height },
    durationMs: seconds > 0 ? seconds * 1000 : null,
    usesOldColors: isGuessedOld || /smpte170m|bt470bg/.test(colors),
  };
}

/** 视频里一共有多少帧。 */
export async function probeFrames(path: string): Promise<number> {
  const output = await run('ffprobe', [
    ...['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0', '-count_packets'],
    ...['-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', '-i', path],
  ]);
  return Number.parseInt(output, 10);
}

export type RecordingInfo = AudioVideoInfo & {
  /** 几乎听不到声音，可能没有录上。照样收下，但要提醒。 */
  quiet: boolean;
};

/** 上传的声音能用的容器。别的格式连试都不试，例如会去读别的文件的播放列表。 */
const RECORDING_DEMUXERS = 'wav,mp3,mov';
const MUSIC_DEMUXERS = `${RECORDING_DEMUXERS},flac`;

/** 人上传的一种声音：叫什么、几个声道、多长，以及不能用时怎么说。 */
interface UploadKind {
  name: string;
  /** 收哪几种，写给人看的和写给 FFmpeg 的。 */
  formats: string;
  demuxers: string;
  channels: 1 | 2;
  limits: { minMs: number; maxMs: number };
  tooLong: string;
  /** 中间有一点损坏就不收。网上下载的 MP3 常常开头夹着别的内容，听不出来，所以音乐只看是不是差不多一样长。 */
  isStrict: boolean;
  /** 有的文件自己听着是好的，只是写得不规范，所以要写明怎么办。 */
  again: string;
}
const RECORDING: UploadKind = {
  name: '录音',
  formats: RECORDING_FORMATS,
  demuxers: RECORDING_DEMUXERS,
  channels: 1,
  limits: RECORDING_LIMITS,
  isStrict: true,
  tooLong: `录音太长，一句台词最多 ${RECORDING_LIMITS.maxMs / 1000} 秒`,
  again: '请用手机的录音功能重新录，或者另存为 M4A 再传',
};
const MUSIC: UploadKind = {
  name: '音乐',
  formats: MUSIC_FORMATS,
  demuxers: MUSIC_DEMUXERS,
  channels: 2,
  limits: MUSIC_LIMITS,
  isStrict: false,
  tooLong: `音乐太长，最多 ${MUSIC_LIMITS.maxMs / 60_000} 分钟`,
  again: '请重新下载，或者另存为 MP3 再传',
};

/** 把人上传的录音转成一段干净的单声道 WAV。 */
export async function convertRecording(path: string, output: string): Promise<RecordingInfo> {
  const info = await convertUpload(path, output, RECORDING);
  return { ...info, quiet: await isQuiet(output) };
}

/** 把人上传的音乐转成一段干净的立体声 WAV，每秒 48000 个采样。文件头正好 44 字节，网页按位置读其中一段。 */
export const convertMusic = (path: string, output: string): Promise<AudioVideoInfo> =>
  convertUpload(path, output, MUSIC);

/** 存好的一段音乐压成 FLAC，声音一点不变，只小一半左右。经过隧道传给自己的机器时用。 */
export const toFlac = (path: string, output: string, signal?: AbortSignal): Promise<void> =>
  runFfmpeg(
    [
      ...['-protocol_whitelist', 'file', '-i', path, '-map', '0:a:0', '-map_metadata', '-1'],
      ...['-c:a', 'flac', '-f', 'flac'],
    ],
    output,
    signal,
  );

/**
 * 把人上传的声音转成一段干净的 WAV：只取声音，去掉封面、位置等附带信息。返回转好之后的真实时长。
 * 转换时从头到尾解码一遍，不完整的不收。
 */
async function convertUpload(
  path: string,
  output: string,
  kind: UploadKind,
): Promise<AudioVideoInfo> {
  const { name, formats, channels, isStrict, tooLong, again } = kind;
  const { minMs, maxMs } = kind.limits;
  const wrongFormat = `不是能识别的${name}。请上传 ${formats}`;
  const input = ['-protocol_whitelist', 'file', '-format_whitelist', kind.demuxers, '-i', path];
  const probed = await run('ffprobe', [
    ...['-v', 'error', '-of', 'json', '-show_entries'],
    'format=format_name,duration:stream=codec_type:stream_disposition=attached_pic',
    ...input,
  ]).catch((error) => {
    throw new UnsuitableMediaError(wrongFormat, { cause: error });
  });
  const { format, streams = [] } = JSON.parse(probed) as {
    format?: { format_name?: string; duration?: string };
    streams?: { codec_type?: string; disposition?: { attached_pic?: number } }[];
  };
  // 音乐软件导出的 M4A 会带一张封面，那不算视频。
  const isVideo = streams.some(
    ({ codec_type, disposition }) => codec_type === 'video' && !disposition?.attached_pic,
  );
  if (isVideo) throw new UnsuitableMediaError(`这是视频，不是${name}。请上传 ${formats}`);
  if (!streams.some(({ codec_type }) => codec_type === 'audio')) {
    throw new UnsuitableMediaError(wrongFormat);
  }

  await runFfmpeg(
    [
      ...(isStrict ? ['-xerror', '-err_detect', 'explode'] : []),
      ...input,
      ...['-map', '0:a:0', '-map_metadata', '-1', '-fflags', '+bitexact'],
      // 很小的文件也可能写着几个小时，多解一点就够判断太长了。
      ...['-t', String(maxMs / 1000 + 1)],
      ...['-ac', String(channels), '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 'wav'],
    ],
    output,
  ).catch((error) => {
    throw new UnsuitableMediaError(`${name}不完整或已损坏，不能从头播放到尾。${again}`, {
      cause: error,
    });
  });
  const info = await inspectAudioVideo(output);
  if (info.durationMs > maxMs) {
    throw new UnsuitableMediaError(tooLong);
  }
  if (info.durationMs < minMs) throw new UnsuitableMediaError(`${name}太短，里面几乎没有内容`);
  // MP3 没有写总长时，读到的是按码率估的，不能拿来比较。
  const declaredMs = Number(format?.duration ?? 0) * 1000;
  const isExact = !format?.format_name?.split(',').includes('mp3');
  if (isExact && declaredMs - info.durationMs > DURATION_TOLERANCE_MS) {
    const { message } = incomplete('文件自己写的', Math.round(declaredMs), info.durationMs);
    throw new UnsuitableMediaError(`${message}。${again}`);
  }
  return info;
}
