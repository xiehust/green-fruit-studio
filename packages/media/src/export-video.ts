import { spawn } from 'node:child_process';
import { setPriority } from 'node:os';
import {
  AUDIO_BITRATE,
  type ExportPiece,
  type ExportPlan,
  FRAME_SIZES,
  fillsFrame,
  frameAt,
  type LevelPoint,
  LOUDNESS_LUFS,
  labelBox,
  levelAt,
  PEAK_DBTP,
  planFrameRate,
  titleFadeMs,
  VIDEO_MAX_BITRATE,
} from '@green-fruit/shared';
import { measureLoudness, passedEnv, probeFrames, probePicture } from './audio-video.ts';

/*
 * 把成片做成 MP4。每个镜头先单独编成一小段，字幕、标识和渐变都已经画上；最后直接接起来，配上混好的声音。画面只
 * 编码一次，中断之后做好的小段还能接着用。
 */

/** 比别的程序让一步，导出时网页和别的任务不会变卡。 */
const NICE = 10;

/** 这么久一帧都没有多编出来，就是卡住了，不会再好。中间看这么多次。 */
const STALLED_MS = 120_000;
const STALLED_LOOKS = 24;

interface RunOptions {
  signal: AbortSignal;
  /** 编好了几帧。 */
  onFrame?: ((frame: number) => void) | undefined;
  /** 多久没有进展就停下。 */
  stalledMs?: number | undefined;
}

/** FFmpeg 一直没有进展，已经停下。 */
export class StalledError extends Error {
  constructor() {
    super('ffmpeg 一直没有进展，已经停下');
    this.name = 'StalledError';
  }
}

/** 运行 FFmpeg，途中报告进度。不限时间：由调用的人决定什么时候中断。 */
function encode(
  args: readonly string[],
  { signal, onFrame, stalledMs = STALLED_MS }: RunOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const common = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-nostats'];
    const child = spawn('ffmpeg', [...common, '-progress', 'pipe:1', ...args], {
      env: passedEnv(),
      signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let problem = '';
    let isStalled = false;
    let latest = '';
    let still = 0;
    // 数看了几次，不看过了多久：电脑睡着之后再醒来，不能算卡住。
    const watch = setInterval(() => {
      still += 1;
      if (still < STALLED_LOOKS) return;
      isStalled = true;
      child.kill('SIGKILL');
    }, stalledMs / STALLED_LOOKS);
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      problem = (problem + text).slice(-2000);
    });
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const last = [...text.matchAll(/^frame=\s*(\d+)$/gm)].at(-1);
      if (last) onFrame?.(Number(last[1]));
      // 只有声音的没有帧数，看做到了几时。
      const now = [...text.matchAll(/^(?:frame|out_time_us)=.*$/gm)].at(-1)?.[0];
      if (now === undefined || now === latest) return;
      latest = now;
      still = 0;
    });
    child.on('spawn', () => {
      try {
        if (child.pid) setPriority(child.pid, NICE);
      } catch {
        // 让不了就算了，例如它已经结束。
      }
    });
    child.on('error', (error) => {
      clearInterval(watch);
      reject(error);
    });
    child.on('close', (code) => {
      clearInterval(watch);
      if (code === 0) return resolve();
      if (isStalled) return reject(new StalledError());
      reject(
        signal.aborted ? signal.reason : new Error(`ffmpeg 失败：${problem.trim().slice(-500)}`),
      );
    });
  });
}

/** 至少取这么长，才一定有一帧。 */
const LAST_FRAME_MS = 100;
/** 从要的地方再早这么多开始读，正在显示的那一帧才一定读得到。比一帧长就够。 */
const LEAD_MS = 100;

export interface PieceFiles {
  /** 视频或图。全黑时为 null。 */
  picture: string | null;
  /** 和 piece.captions 一一对应的图，以及放在画面的哪里。 */
  captions: { path: string; top: number }[];
  /** 和 piece.titles 一一对应。 */
  titles: { path: string; top: number }[];
  /** “AI 生成”的图。不标明时为 null。 */
  label: string | null;
}

/** 把一个镜头编成一小段，正好 endFrame - startFrame 帧，没有声音。 */
export async function encodePiece(
  piece: ExportPiece,
  files: PieceFiles,
  plan: Pick<ExportPlan, 'aspectRatio' | 'frameRate' | 'brightness'>,
  output: string,
  { threads, ...options }: RunOptions & { threads: number },
): Promise<void> {
  const { aspectRatio, brightness } = plan;
  const frameRate = planFrameRate(plan);
  const { width, height } = FRAME_SIZES[aspectRatio];
  const frames = piece.endFrame - piece.startFrame;
  const local = ['-protocol_whitelist', 'file'];
  const inputs: string[] = [];
  const steps: string[] = [];
  const size = `${width}:${height}`;
  if (piece.picture.kind === 'video' && files.picture) {
    const { fromMs, toMs } = piece.picture;
    const video = await probePicture(files.picture);
    const { durationMs, usesOldColors } = video;
    // 声音可能比画面长，裁到画面放完之后的，停在最后一帧。
    const last = Math.max(0, (durationMs ?? Number.POSITIVE_INFINITY) - LAST_FRAME_MS);
    const start = Math.min(fromMs, last);
    const lead = Math.min(start, LEAD_MS);
    const length = lead + Math.max(LAST_FRAME_MS, toMs - start);
    inputs.push(...['-ss', String((start - lead) / 1000), '-t', String(length / 1000)]);
    inputs.push(...local, '-i', files.picture);
    // 导出的一律写成高清的算法，不换算的话颜色会偏。
    const colors = usesOldColors ? ':in_color_matrix=bt601:out_color_matrix=bt709' : '';
    // 比例只差一点点的铺满，差得多的整个放进去，四周补黑，和预览里一样。放完了停在最后一帧。
    const [fit, trim] = fillsFrame(video, aspectRatio)
      ? ['increase', `crop=${size}`]
      : ['decrease', `pad=${size}:-1:-1`];
    steps.push(
      // 那一刻正在显示的那一帧放在最前面，和浏览器一样，不是下一帧。
      `[0:v]setpts=PTS-${lead / 1000}/TB,fps=${frameRate}:start_time=0,scale=${size}:force_original_aspect_ratio=${fit}:flags=lanczos${colors},${trim},setsar=1,tpad=stop_mode=clone:stop=-1`,
    );
  } else if (piece.picture.kind === 'still' && files.picture) {
    inputs.push(...local, '-i', files.picture);
    // 图铺满画面，多出来的裁掉。
    steps.push(
      `[0:v]scale=${size}:force_original_aspect_ratio=increase:flags=lanczos:out_color_matrix=bt709:out_range=tv,crop=${size},setsar=1,format=yuv420p,loop=-1:1,fps=${frameRate}`,
    );
  } else {
    inputs.push('-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${frameRate}`);
    steps.push('[0:v]setsar=1');
  }
  steps[0] += `,trim=end_frame=${frames},setpts=N/${frameRate}/TB,format=yuv420p[p0]`;

  let last = 'p0';
  /** before 是叠上去之前先做什么，when 是哪几帧要叠。 */
  const overlay = (
    path: string,
    { x, y, before = '', when = '' }: { x: number; y: number; before?: string; when?: string },
  ) => {
    const index = inputs.filter((one) => one === '-i').length;
    inputs.push(...local, '-i', path);
    const next = `p${index}`;
    const matrix = 'scale=out_color_matrix=bt709:out_range=tv,format=yuva420p';
    steps.push(`[${index}:v]${before}${matrix}[o${index}]`);
    steps.push(`[${last}][o${index}]overlay=${x}:${y}${when}[${next}]`);
    last = next;
  };
  const during = ({ startFrame, endFrame }: { startFrame: number; endFrame: number }) =>
    `:enable='between(n,${startFrame - piece.startFrame},${endFrame - piece.startFrame - 1})'`;
  for (const [index, caption] of piece.captions.entries()) {
    const file = files.captions[index];
    if (!file) throw new Error('字幕的图不够');
    overlay(file.path, { x: 0, y: file.top, when: during(caption) });
  }
  for (const [index, { title, ...span }] of piece.titles.entries()) {
    const file = files.titles[index];
    if (!file) throw new Error('片名的图不够');
    // 时间换成从这一条开始算起，渐变就和它在哪几个镜头里没有关系。加上 zero 秒，免得在它开始之前是负的：fade 不认负的时间。
    // 图读进来时一格是 1/25 秒，别的帧数对不上，有的版本会漏掉一两帧，所以先换成一格一帧，都用整数算。
    const zero = Math.ceil(frames / frameRate) + 1;
    const moved = zero * frameRate + piece.startFrame - frameAt(title.startMs, frameRate);
    const fade = titleFadeMs(title) / 1000;
    const last = zero + (title.endMs - title.startMs) / 1000 - fade;
    const fades = `fade=in:st=${zero}:d=${fade}:alpha=1,fade=out:st=${last}:d=${fade}:alpha=1`;
    const before = `format=rgba,loop=-1:1,settb=1/${frameRate},setpts=N+${moved},${fades},setpts=PTS-${moved},`;
    overlay(file.path, { x: 0, y: file.top, before, when: during(span) });
  }
  if (files.label) {
    const { left, top } = labelBox(aspectRatio);
    overlay(files.label, { x: left, y: top });
  }
  const dim = dimming(piece, brightness, frameRate);
  steps.push(
    `[${last}]${dim ? `${dim},` : ''}setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709[out]`,
  );
  await encode(
    [
      ...inputs,
      ...['-filter_complex', steps.join(';'), '-map', '[out]', '-an'],
      // 不写明的话，编码时一律当成 25 帧，24 帧的时间就乱了。
      ...['-frames:v', String(frames), '-r', String(frameRate), '-threads', String(threads)],
      ...['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high'],
      ...['-maxrate', String(VIDEO_MAX_BITRATE), '-bufsize', String(VIDEO_MAX_BITRATE * 2)],
      ...['-pix_fmt', 'yuv420p', '-g', String(frameRate * 2)],
      ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'],
      // 24、25 和 30 帧都除得尽，每一帧的时间都是准的。
      ...['-video_track_timescale', '19200', '-f', 'mp4', output],
    ],
    options,
  );
}

/** 电视范围里的黑是 16，不是 0，所以变暗时往 16 靠。 */
const BLACK = 16 / 255;

/** 渐入渐出：整个画面连同字幕一起变暗。这一段一直是亮的时为空。 */
function dimming(
  { startFrame, endFrame }: ExportPiece,
  brightness: readonly LevelPoint[],
  frameRate: number,
): string {
  const msAt = (frame: number) => (frame * 1000) / frameRate;
  const isBright = [startFrame, endFrame].every((frame) => levelAt(brightness, msAt(frame)) === 1);
  const isInside = brightness.some(
    ({ atMs, level }) => level < 1 && atMs > msAt(startFrame) && atMs < msAt(endFrame),
  );
  if (isBright && !isInside) return '';
  // 折线写成一层套一层的判断。T 是从整集开头数起的毫秒。
  const at = `((n+${startFrame})*${1000 / frameRate})`;
  const last = brightness.at(-1)?.level ?? 1;
  let level = String(last);
  for (let index = brightness.length - 1; index >= 0; index -= 1) {
    const [before, after] = [brightness[index - 1], brightness[index]];
    if (!after) continue;
    const slope = before ? (after.level - before.level) / (after.atMs - before.atMs) : 0;
    const own = before ? `(${before.level}+(${at}-${before.atMs})*${slope})` : String(after.level);
    level = `if(lt(${at},${after.atMs}),${own},${level})`;
  }
  const brighter = `-(1-(${level}))*${0.5 - BLACK}`;
  return `eq=contrast='${level}':brightness='${brighter}':saturation='${level}':eval=frame`;
}

/** 声音整体加减多少分贝。几乎没有声音的不放大，不然只剩杂音。 */
const MAX_GAIN_DB = 30;
/** 压成 AAC 之后，峰值会再高出一点。 */
const ENCODER_HEADROOM_DB = 0.5;

/**
 * 接起来，配上声音。list 是按 FFmpeg 的写法列好的小段；sound 是混好的声音，48000 赫兹、立体声、32 位浮点，没有
 * 文件头。整集的音量一起加减到平台常用的响度，再压住个别太高的峰。
 */
export async function joinPieces(
  { list, sound, output }: { list: string; sound: string; output: string },
  options: RunOptions,
): Promise<void> {
  const raw = ['-f', 'f32le', '-ar', '48000', '-ac', '2', '-protocol_whitelist', 'file'];
  const loudness = await measureLoudness([...raw, '-i', sound], options.signal);
  const gain = loudness === null ? 0 : Math.min(MAX_GAIN_DB, LOUDNESS_LUFS - loudness);
  const peak = 10 ** ((PEAK_DBTP - ENCODER_HEADROOM_DB) / 20);
  // 放大到 4 倍的采样再压，两个采样之间的峰也管得到。
  const filter = `volume=${gain.toFixed(2)}dB,aresample=192000,alimiter=limit=${peak.toFixed(4)}:attack=5:release=80:level=disabled,aresample=48000`;
  await encode(
    [
      ...['-protocol_whitelist', 'file', '-f', 'concat', '-safe', '0', '-i', list],
      ...[...raw, '-i', sound, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy'],
      ...['-af', filter, '-c:a', 'aac', '-b:a', String(AUDIO_BITRATE)],
      ...['-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output],
    ],
    options,
  );
}

/** 接好的文件里正好有这么多帧。少了一段、多了一段都看得出来。 */
export async function requireFrames(path: string, frames: number): Promise<void> {
  const found = await probeFrames(path);
  if (found !== frames) throw new Error(`做好的视频有 ${found} 帧，应该是 ${frames} 帧`);
}

/** 整集的一条声音，存成 WAV。sound 的格式和 joinPieces 一样。大小不动，只压住会爆音的地方。 */
export const saveTrack = (sound: string, output: string, options: RunOptions): Promise<void> =>
  encode(
    [
      ...['-f', 'f32le', '-ar', '48000', '-ac', '2', '-protocol_whitelist', 'file', '-i', sound],
      ...['-af', 'alimiter=limit=0.98:attack=5:release=80:level=disabled'],
      ...['-c:a', 'pcm_s16le', '-f', 'wav', output],
    ],
    options,
  );
