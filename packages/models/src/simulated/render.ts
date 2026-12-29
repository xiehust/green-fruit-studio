import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type MediaStore, runFfmpeg } from '@green-fruit/media';
import type { AspectRatio } from '@green-fruit/shared';
import { readDirection } from './direction.ts';
import { SIMULATED_FRAME_RATE } from './frame-rate.ts';
import { compose, RAIN_SLANT, type View } from './picture.ts';

const LABEL_IMAGE = fileURLToPath(new URL('../../assets/simulated-label.png', import.meta.url));

/** 画面的短边和长边。768P 官方没有写明具体像素，按短边 768 取偶数。 */
const SIDES: Record<string, [number, number]> = { '768P': [768, 1366], '1080p': [1080, 1920] };
/** 画面每秒动几次。动漫常用“一拍二”，缓慢的移动看不出差别，画起来快一倍。 */
const MOVES_PER_SECOND = 12;
/** 雨每秒落下几个画面的高度。 */
const RAIN_SPEED = 1.5;

export interface VideoPayload {
  /** 早期的记录没有，都是 MiniMax H3。 */
  model?: string;
  jobId: string;
  prompt: string;
  durationSeconds: number;
  aspectRatio: AspectRatio;
  images: string[];
  audio: string | null;
}

/**
 * 画一段模拟视频：地点图铺满画面，人物在前面，镜头缓慢移动，右上角标明是模拟的。声音就是送来的整段配音。
 * take 是这个镜头的第几个候选，每个的取景、位置和色调不同。
 */
export async function renderVideo(
  { prompt, durationSeconds, aspectRatio, images, audio }: VideoPayload,
  take: number,
  media: MediaStore,
  signal: AbortSignal,
  /** 模型的清晰度，写法和 VideoModel 的一样。 */
  resolution = '768P',
): Promise<Buffer> {
  const sides = SIDES[resolution];
  if (!sides) throw new Error(`不知道 ${resolution} 的画面多大`);
  const [short, long] = sides;
  const [width, height] = aspectRatio === '16:9' ? [long, short] : [short, long];
  const frame = { width, height };
  const picture = await compose(
    images.map((id) => media.localPath(id)),
    readDirection(prompt, images.length),
    frame,
    take,
  );
  signal.throwIfAborted();
  const directory = await media.createTemporary();
  try {
    const { scene, people, rain, view } = picture;
    const layers = [scene, people, rain].filter((layer) => layer !== null);
    const inputs = await Promise.all(
      layers.map(async (layer, index) => {
        const path = join(directory, `layer-${index}.rgba`);
        await writeFile(path, layer.data);
        const size = `${layer.width}x${layer.height}`;
        return ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', size, '-i', path];
      }),
    );
    const frames = durationSeconds * MOVES_PER_SECOND;
    // 静止的一张反复用，只解码一次。多给一张，补成 24 帧时结尾才不会少，再由 -t 截到正好。
    const still = (format: string) =>
      `scale=out_color_matrix=bt709:out_range=tv,format=${format},loop=-1:1,fps=${MOVES_PER_SECOND},trim=end_frame=${frames + 1}`;
    const margin = Math.round(Math.min(width, height) * 0.026);
    const fallen = `mod(t*${RAIN_SPEED},1)`;
    const enlarge = scene.width < width ? `,scale=${width}:${height}:flags=bilinear` : '';
    const filters = [
      `[0:v]${still('yuv420p')},${moving(view, frames)}${enlarge}[scene]`,
      ...(people ? [`[1:v]${still('yuva420p')}[people]`, '[scene][people]overlay[scene]'] : []),
      ...(rain
        ? [
            `[${layers.indexOf(rain)}:v]${still('yuva420p')}[rain]`,
            `[scene][rain]overlay=x='-${height * RAIN_SLANT}*${fallen}':y='${height}*(${fallen}-1)'[scene]`,
          ]
        : []),
      `[${layers.length}:v]scale=${Math.round(Math.min(width, height) * 0.26)}:-2[label]`,
      `[scene][label]overlay=W-w-${margin}:${margin},fps=${SIMULATED_FRAME_RATE},format=yuv420p[out]`,
    ];
    const path = join(directory, 'video.mp4');
    await runFfmpeg(
      [
        ...inputs.flat(),
        ...['-i', LABEL_IMAGE],
        ...(audio
          ? ['-protocol_whitelist', 'file', '-i', media.localPath(audio)]
          : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono']),
        ...['-filter_complex', filters.join(';')],
        ...['-map', '[out]', '-map', `${layers.length + 1}:a`],
        ...['-t', String(durationSeconds), '-c:v', 'libx264', '-preset', 'veryfast'],
        ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'],
        ...['-c:a', 'aac', '-ac', '2', '-movflags', '+faststart'],
      ],
      path,
      signal,
    );
    return await readFile(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 取景框从开头匀速移到结尾。按小数取样，慢慢移动时不会一格一格地跳。 */
function moving({ start, end, sway }: View, frames: number): string {
  const edge = (side: keyof View['start']) =>
    `(${start[side].toFixed(5)}+${(end[side] - start[side]).toFixed(5)}*in/${frames})`;
  const [across, down] = [`${sway}*sin(in/4.5)`, `${sway}*sin(in/3.2+1)`];
  const [left, right] = [`W*(${edge('left')}+${across})`, `W-W*(${edge('right')}-${across})`];
  const [top, bottom] = [`H*(${edge('top')}+${down})`, `H-H*(${edge('bottom')}-${down})`];
  const corners = {
    x0: left,
    y0: top,
    x1: right,
    y1: top,
    x2: left,
    y2: bottom,
    x3: right,
    y3: bottom,
  };
  const written = Object.entries(corners).map(([name, value]) => `${name}='${value}'`);
  return `perspective=${written.join(':')}:interpolation=linear:eval=frame`;
}
