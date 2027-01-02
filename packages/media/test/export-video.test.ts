import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  type AspectRatio,
  type ExportPlan,
  frameAt,
  msOfFrame,
  piecesOf,
  titleLevelAt,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import {
  encodePiece,
  inspectAudioVideo,
  joinPieces,
  mixSound,
  requireFrames,
  runFfmpeg,
  StalledError,
} from '../src/index.ts';

const run = promisify(execFile);
// 真的编码好几段视频，GitHub 的机器忙的时候要慢好几倍。
vi.setConfig({ testTimeout: 60_000 });
let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-export-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));
const at = (name: string) => join(directory, name);
const { signal } = new AbortController();

/** 一段灰的视频，每一帧比前一帧亮一点，从灰度就知道是第几帧。横的，24 帧，大小和导出的不一样。 */
async function countingVideo(name: string, seconds: number) {
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', `color=c=black:s=640x360:r=24:d=${seconds}`],
      ...['-vf', "geq=lum='40+N*2':cb=128:cr=128", '-c:v', 'libx264', '-crf', '4'],
      ...['-pix_fmt', 'yuv420p', '-colorspace', 'bt709'],
    ],
    at(name),
  );
}
/** 导出的每一帧，取画面里一小块的平均灰度（0 到 255，电视范围）。 */
async function grays(path: string, crop: string): Promise<number[]> {
  const { stdout } = await run(
    'ffmpeg',
    [
      ...['-v', 'error', '-i', path, '-vf', `crop=${crop},scale=1:1:flags=area,format=gray`],
      ...['-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
    ],
    { encoding: 'buffer', maxBuffer: 1 << 20 },
  );
  // FFmpeg 转成灰度时把 16 到 235 拉开成了 0 到 255，换回视频里的数字。
  return [...stdout].map((gray) => 16 + (gray * 219) / 255);
}

const base: ExportPlan = {
  ...{ aspectRatio: '16:9', durationMs: 0, shots: [], cues: [], captions: [] },
  ...{
    captionStyle: { size: 'medium', place: 'low' },
    music: null,
    brightness: [],
    labeled: false,
  },
};
const shot = (startMs: number, endMs: number, picture: ExportPlan['shots'][number]['picture']) => ({
  ...{ shotId: `${startMs}`, number: 1, startMs, endMs, picture, lines: [] },
  ...{ selected: true, expired: false, simulated: false },
});

/** 照计划做一遍，和后台做的一样，返回文件。声音是静音。 */
async function make(name: string, plan: ExportPlan, sources: Record<string, string>) {
  const pieces = piecesOf(plan);
  const box = await sharp({
    create: { width: 1920, height: 100, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toBuffer();
  await writeFile(at('caption.png'), box);
  const names: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    const path = `${name}-${index}.mp4`;
    names.push(path);
    const files = {
      picture: piece.picture.kind === 'blank' ? null : at(sources[piece.picture.mediaId] ?? ''),
      captions: piece.captions.map(() => ({ path: at('caption.png'), top: 900 })),
      titles: piece.titles.map(() => ({ path: at('caption.png'), top: 200 })),
      label: null,
    };
    await encodePiece(piece, files, plan, at(path), { signal, threads: 4 });
    await requireFrames(at(path), piece.endFrame - piece.startFrame);
  }
  await writeFile(at(`${name}.txt`), names.map((one) => `file '${one}'\n`).join(''));
  await mixSound(plan, (id) => at(sources[id] ?? ''), at(`${name}.f32`), signal);
  const output = at(`${name}.mp4`);
  await joinPieces({ list: at(`${name}.txt`), sound: at(`${name}.f32`), output }, { signal });
  return output;
}

test('每一帧都是计划里的那一帧：裁切的地方准，放完停在最后一帧，字幕正好在那几帧，首尾相接', async () => {
  await countingVideo('counting.mp4', 4);
  const video = (fromMs: number, toMs: number) =>
    ({ kind: 'video', jobId: '', mediaId: 'counting', fromMs, toMs }) as const;
  // 切点不在 25 帧的格子上：0.7 秒是第 17.5 帧。
  const plan: ExportPlan = {
    ...{ ...base, durationMs: 4900 },
    shots: [
      shot(0, 1700, video(500, 2200)),
      shot(1700, 2700, { kind: 'blank' }),
      shot(2700, 4900, video(2000, 3500)),
    ],
    captions: [
      { key: 'a', startMs: 1000, endMs: 2000, lines: ['一'] },
      { key: 'b', startMs: 3000, endMs: 3400, lines: ['二'] },
    ],
  };
  const output = await make('frames', plan, { counting: 'counting.mp4' });
  await requireFrames(output, frameAt(4900, 25));
  expect(await inspectAudioVideo(output, 4900)).toMatchObject({ width: 1920, height: 1080 });

  const picture = await grays(output, '200:200:800:300');
  expect(picture).toHaveLength(frameAt(4900, 25));
  /** 从灰度认出是源视频的第几帧。 */
  const sourceFrame = (gray: number) => (gray - 40) / 2;
  for (const [frame, gray] of picture.entries()) {
    const ms = frame * 40;
    if (frame < frameAt(1700, 25)) {
      expect(Math.abs(sourceFrame(gray) - ((500 + ms) * 24) / 1000), `${frame}`).toBeLessThan(1.3);
    } else if (frame < frameAt(2700, 25)) expect(gray).toBeLessThan(18);
    else {
      const wanted = Math.min(3500 - 42, 2000 + ms - 2700);
      expect(Math.abs(sourceFrame(gray) - (wanted * 24) / 1000), `${frame}`).toBeLessThan(1.3);
    }
  }
  // 红色的字幕条在画面下面，灰度约 63，比那里的画面和黑都好认。
  const caption = await grays(output, '100:60:900:920');
  const shown = caption.flatMap((gray, frame) => (Math.abs(gray - 63) < 4 ? [frame] : []));
  const range = (from: number, to: number) =>
    Array.from(
      { length: frameAt(to, 25) - frameAt(from, 25) },
      (_, index) => frameAt(from, 25) + index,
    );
  const isAmbiguous = (frame: number) => Math.abs((picture[frame] ?? 0) - 63) < 6;
  expect(shown.filter((frame) => !isAmbiguous(frame))).toEqual(
    [...range(1000, 2000), ...range(3000, 3400)].filter((frame) => !isAmbiguous(frame)),
  );
});

/** 画面中间一块的颜色，视频里存的三个数。 */
async function yuvOf(path: string): Promise<number[]> {
  const { stdout } = await run(
    'ffmpeg',
    [
      ...[
        '-v',
        'error',
        '-i',
        path,
        '-frames:v',
        '1',
        '-vf',
        'crop=iw/8:ih/8,scale=2:2:flags=area',
      ],
      ...['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-'],
    ],
    { encoding: 'buffer' },
  );
  return [stdout[0] ?? 0, stdout[4] ?? 0, stdout[5] ?? 0];
}

test('裁到画面放完之后的，停在最后一帧：24 帧的视频只剩最后一点，或者声音比画面长', async () => {
  await countingVideo('short.mp4', 4);
  await runFfmpeg(
    [
      ...['-i', at('short.mp4'), '-f', 'lavfi', '-i', 'sine=duration=6'],
      ...['-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac'],
    ],
    at('longer.mp4'),
  );
  const picture = (mediaId: string, fromMs: number, toMs: number) =>
    ({ kind: 'video', jobId: '', mediaId, fromMs, toMs }) as const;
  const plan = {
    ...{ ...base, durationMs: 3000 },
    shots: [
      shot(0, 1000, picture('counting', 3960, 4000)),
      shot(1000, 2000, picture('longer', 5900, 6000)),
      shot(2000, 3000, picture('longer', 4000, 5000)),
    ],
  };
  const sources = { counting: 'short.mp4', longer: 'longer.mp4' };
  const seen = await grays(await make('past', plan, sources), '200:200:800:300');
  expect(seen).toHaveLength(75);
  // 最后一帧是第 95 帧，前面最多带上两帧。
  for (const [index, gray] of seen.entries()) {
    expect(Math.abs(gray - (40 + 95 * 2)), `第 ${index} 帧`).toBeLessThan(6);
  }
});

test('颜色不变：高清的原样，写明是标清算法的换算过来；没有写明的看画面多高，和浏览器一样', async () => {
  // 同一种绿，高清的算法存成 105、98、103，标清的存成 99、102、106。
  const [hd, sd] = [
    [105, 98, 103],
    [99, 102, 106],
  ] as const;
  for (const [name, [y, u, v], tags, size] of [
    ['hd', hd, ['-colorspace', 'bt709'], '640x360'],
    ['plain', hd, [], '1280x720'],
    ['small', sd, [], '640x360'],
    ['sd', sd, ['-colorspace', 'smpte170m'], '640x360'],
  ] as const) {
    await runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `color=c=black:s=${size}:r=25:d=1`],
        ...['-vf', `geq=lum=${y}:cb=${u}:cr=${v}`, ...tags, '-c:v', 'libx264', '-crf', '4'],
      ],
      at(`${name}.mp4`),
    );
    const picture = { kind: 'video', jobId: '', mediaId: name, fromMs: 0, toMs: 1000 } as const;
    const plan = { ...base, durationMs: 1000, shots: [shot(0, 1000, picture)] };
    const seen = await yuvOf(await make(`color-${name}`, plan, { [name]: `${name}.mp4` }));
    for (const [index, wanted] of hd.entries()) {
      expect(Math.abs((seen[index] ?? 0) - wanted), `${name}：${seen}`).toBeLessThanOrEqual(2);
    }
  }
});

/** 一段灰的视频，四边各有一圈 16 像素宽的白边：裁掉了多少、有没有补黑，从导出的四边都量得出来。 */
async function framedVideo(name: string, size: string) {
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', `color=c=gray:s=${size}:r=24:d=1`],
      ...['-vf', 'drawbox=c=white:t=16', '-c:v', 'libx264', '-crf', '4'],
      ...['-pix_fmt', 'yuv420p', '-colorspace', 'bt709'],
    ],
    at(name),
  );
}
/** 最后一帧的四边，从画面正中往外看：最外面有几个像素是黑的，接着有几个是白的。 */
async function edgesOf(path: string, { width, height }: { width: number; height: number }) {
  const { stdout } = await run(
    'ffmpeg',
    [
      ...['-v', 'error', '-sseof', '-0.1', '-i', path, '-frames:v', '1'],
      ...['-pix_fmt', 'gray', '-f', 'rawvideo', '-'],
    ],
    { encoding: 'buffer', maxBuffer: 8 << 20 },
  );
  expect(stdout).toHaveLength(width * height);
  const row = [...stdout.subarray((width * height) / 2, (width * height) / 2 + width)];
  const column = Array.from({ length: height }, (_, y) => stdout[y * width + width / 2] ?? 0);
  const measure = (line: number[]) => {
    const black = line.findIndex((gray) => gray > 40);
    return { black, white: line.slice(black).findIndex((gray) => gray < 190) };
  };
  return {
    ...{ left: measure(row), right: measure(row.toReversed()) },
    ...{ top: measure(column), bottom: measure(column.toReversed()) },
  };
}

test('比例只差一点点的铺满，四边都没有黑边，两边裁得一样多；16:9 的不裁；差得多的不裁，四周补黑', async () => {
  // 每一边应该有多少黑的、多少白的：不裁时，白边跟着画面一起放大。
  const cases: [string, AspectRatio, { across: number[]; down: number[] }][] = [
    // 放大到 1920×1097，上下一共裁掉 17。
    ['1344x768', '16:9', { across: [0, 22.9], down: [0, 14.3] }],
    ['768x1344', '9:16', { across: [0, 14.3], down: [0, 22.9] }],
    ['1280x720', '16:9', { across: [0, 24], down: [0, 24] }],
    ['720x1280', '9:16', { across: [0, 24], down: [0, 24] }],
    ['1280x720', '9:16', { across: [0, 13.5], down: [656, 13.5] }],
    ['1024x768', '16:9', { across: [240, 22.5], down: [0, 22.5] }],
  ];
  for (const [size, aspectRatio, { across, down }] of cases) {
    const name = `framed-${size}-${aspectRatio[0]}`;
    await framedVideo(`${name}.mp4`, size);
    const picture = { kind: 'video', jobId: '', mediaId: name, fromMs: 0, toMs: 400 } as const;
    const plan = { ...base, aspectRatio, durationMs: 400, shots: [shot(0, 400, picture)] };
    const output = await make(`${name}-out`, plan, { [name]: `${name}.mp4` });
    const frame =
      aspectRatio === '16:9' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
    const edges = await edgesOf(output, frame);
    for (const [side, [black = 0, white = 0]] of [
      ...(['left', 'right'] as const).map((one) => [one, across] as const),
      ...(['top', 'bottom'] as const).map((one) => [one, down] as const),
    ]) {
      const what = `${size} 放进 ${aspectRatio}，${side}：${JSON.stringify(edges[side])}`;
      // 本来没有黑边的，一个像素都不能有。
      if (black === 0) expect(edges[side].black, what).toBe(0);
      else expect(Math.abs(edges[side].black - black), what).toBeLessThanOrEqual(1);
      expect(Math.abs(edges[side].white - white), what).toBeLessThan(2);
    }
  }
});

test('渐入渐出跨过几个镜头也是一条直线，字幕跟着一起变暗', async () => {
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', 'color=c=white:s=640x360:r=25:d=3', '-c:v', 'libx264'],
      ...['-pix_fmt', 'yuv420p'],
    ],
    at('white.mp4'),
  );
  const white = (fromMs: number, toMs: number) =>
    ({ kind: 'video', jobId: '', mediaId: 'white', fromMs, toMs }) as const;
  const plan: ExportPlan = {
    ...{ ...base, durationMs: 3000 },
    shots: [shot(0, 600, white(0, 600)), shot(600, 3000, white(600, 3000))],
    brightness: [
      { atMs: 0, level: 0 },
      { atMs: 1000, level: 1 },
      { atMs: 2000, level: 1 },
      { atMs: 3000, level: 0 },
    ],
  };
  const seen = await grays(await make('fades', plan, { white: 'white.mp4' }), '200:200:800:300');
  for (const [frame, gray] of seen.entries()) {
    const ms = frame * 40;
    const level = ms < 1000 ? ms / 1000 : ms > 2000 ? (3000 - ms) / 1000 : 1;
    expect(Math.abs(gray - (16 + level * 219)), `第 ${frame} 帧`).toBeLessThan(5);
  }
});

const RATE = 48_000;
/** 混好的声音里，从 fromMs 起 10 毫秒的平均大小，只看左声道。 */
async function levelsOf(path: string) {
  const bytes = await readFile(path);
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  return {
    seconds: samples.length / 2 / RATE,
    at: (fromMs: number, lengthMs = 10) => {
      const first = Math.round((fromMs * RATE) / 1000);
      const count = Math.round((lengthMs * RATE) / 1000);
      let sum = 0;
      for (let index = first; index < first + count; index += 1)
        sum += (samples[index * 2] ?? 0) ** 2;
      return Math.sqrt(sum / count);
    },
  };
}
/** 两边都是一样响的。用 -ac 2 会变轻。 */
const BOTH = ['-af', 'pan=stereo|c0=c0|c1=c0'];
const tone = (name: string, seconds: number, options: string[] = []) =>
  runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`],
      ...['-fflags', '+bitexact', '-c:a', 'pcm_s16le', ...options],
    ],
    at(name),
  );

test('混音：从写好的时间开始，切开的只放那一截，音乐照折线变，长度和画面一样；跨过 10 秒也接得上', async () => {
  await tone('voice.wav', 1);
  await tone('sound.wav', 5, BOTH);
  await tone('music.wav', 20, BOTH);
  const cue = { isCut: false, shotIds: [], offsetMs: 0, lengthMs: null };
  const plan: ExportPlan = {
    ...{ ...base, durationMs: 12_000 },
    cues: [
      { ...cue, key: 'a', mediaId: 'voice', startMs: 1234, endMs: 2234 },
      { ...cue, key: 'b', mediaId: 'voice', startMs: 9500, endMs: 10_500 },
      {
        ...{ ...cue, key: 'c', mediaId: 'sound', startMs: 4000, endMs: 5000 },
        ...{ isCut: true, offsetMs: 2000, lengthMs: 1000 },
      },
    ],
  };
  const files: Record<string, string> = {
    voice: 'voice.wav',
    sound: 'sound.wav',
    music: 'music.wav',
  };
  const pathOf = (id: string) => at(files[id] ?? '');
  await mixSound(plan, pathOf, at('mix.f32'), signal);
  const mixed = await levelsOf(at('mix.f32'));
  expect(mixed.seconds).toBe(12);
  const loud = mixed.at(1500);
  expect(loud).toBeGreaterThan(0.05);
  expect([mixed.at(1220), mixed.at(2240), mixed.at(3985), mixed.at(5005)]).toEqual([0, 0, 0, 0]);
  for (const ms of [1240, 2220, 4010, 4980, 9510, 9995, 10_005, 10_480]) {
    expect(mixed.at(ms), `${ms} 毫秒`).toBeCloseTo(loud, 2);
  }

  const levels = [
    { atMs: 0, level: 0.8 },
    { atMs: 6000, level: 0.2 },
    { atMs: 11_000, level: 0.2 },
  ];
  const music = { mediaId: 'music', fromMs: 3000, startMs: 0, endMs: 11_000, levels };
  await mixSound({ ...plan, cues: [], music }, pathOf, at('music.f32'), signal);
  const own = await levelsOf(at('music.f32'));
  const full = own.at(0) / 0.8;
  expect(own.at(3000) / full).toBeCloseTo(0.5, 2);
  expect(own.at(9995) / full).toBeCloseTo(0.2, 2);
  expect(own.at(10_005) / full).toBeCloseTo(0.2, 2);
  expect(own.at(11_010)).toBe(0);
});

test('一个声道的录音混进去和原来一样响，和音乐的比例不变，和浏览器里一样', async () => {
  await tone('mono.wav', 2);
  await tone('stereo.wav', 2, BOTH);
  const levelOf = async (name: string) => {
    await runFfmpeg(['-i', at(name), '-af', 'pan=1c|c0=c0', '-f', 'f32le'], at(`${name}.f32`));
    const bytes = await readFile(at(`${name}.f32`));
    const samples = new Float32Array(Uint8Array.from(bytes).buffer);
    return Math.sqrt(samples.reduce((sum, one) => sum + one * one, 0) / samples.length);
  };
  const original = await levelOf('mono.wav');
  expect(await levelOf('stereo.wav')).toBeCloseTo(original, 3);
  const pathOf = (id: string) => at(id);
  const cue = { key: 'a', mediaId: 'mono.wav', startMs: 0, endMs: 2000, shotIds: [] };
  const voice = { ...base, durationMs: 2000, cues: [{ ...cue, ...whole }] };
  await mixSound(voice, pathOf, at('voice.f32'), signal);
  const music = {
    ...{ mediaId: 'stereo.wav', fromMs: 0, startMs: 0, endMs: 2000 },
    levels: [{ atMs: 0, level: 0.5 }],
  };
  await mixSound({ ...voice, cues: [], music }, pathOf, at('half.f32'), signal);
  const spoken = (await levelsOf(at('voice.f32'))).at(500, 1000);
  const played = (await levelsOf(at('half.f32'))).at(500, 1000);
  expect(spoken / original).toBeCloseTo(1, 2);
  expect(played / spoken).toBeCloseTo(0.5, 2);
});
const whole = { offsetMs: 0, lengthMs: null, isCut: false };

test('响度统一到平台常用的，轻的变响、响的变轻，峰值不超；没有声音的不会放大成杂音', async () => {
  const measure = async (path: string) => {
    const { stderr } = await run('ffmpeg', [
      ...['-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    ]);
    const summary = stderr.slice(stderr.lastIndexOf('Summary'));
    return {
      loudness: Number(/I:\s+(-?[\d.]+|-inf)/.exec(summary)?.[1]),
      peak: Number(/Peak:\s+(-?[\d.]+|-inf)/.exec(summary)?.[1]),
    };
  };
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', 'color=c=gray:s=1920x1080:r=25:d=4', '-c:v', 'libx264'],
      ...['-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
    ],
    at('gray.mp4'),
  );
  await writeFile(at('gray.txt'), "file 'gray.mp4'\n");
  for (const [name, volume] of [
    ['quiet', 0.15],
    ['loud', 7],
    ['silent', 0],
  ] as const) {
    await runFfmpeg(
      [
        // 忽大忽小的杂音，有很高的峰，像真的声音。
        ...['-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=4:seed=3'],
        ...['-af', `tremolo=f=3:d=0.9,volume=${volume}`, '-ac', '2', '-f', 'f32le'],
      ],
      at(`${name}.f32`),
    );
    const output = at(`${name}.mp4`);
    await joinPieces({ list: at('gray.txt'), sound: at(`${name}.f32`), output }, { signal });
    const { loudness, peak } = await measure(output);
    if (name === 'silent') expect(loudness).toBeLessThan(-60);
    else {
      expect(Math.abs(loudness + 14), name).toBeLessThan(1);
      expect(peak, name).toBeLessThanOrEqual(-1);
    }
  }
});

test('中断时马上停下；坏的文件说明没有做成', async () => {
  const stop = new AbortController();
  const plan = { ...base, durationMs: 60_000, shots: [shot(0, 60_000, { kind: 'blank' })] };
  const [piece] = piecesOf(plan);
  if (!piece) throw new Error('没有小段');
  const files = { picture: null, captions: [], titles: [], label: null };
  const own = { signal: stop.signal, threads: 2, onFrame: () => stop.abort(new Error('停')) };
  await expect(encodePiece(piece, files, plan, at('stopped.mp4'), own)).rejects.toThrow();
  await writeFile(at('bad.mp4'), '不是视频');
  const bad = {
    ...piece,
    picture: { kind: 'video', jobId: '', mediaId: '', fromMs: 0, toMs: 1000 } as const,
  };
  const attempt = encodePiece(bad, { ...files, picture: at('bad.mp4') }, plan, at('bad-out.mp4'), {
    ...{ signal, threads: 2 },
  });
  await expect(attempt).rejects.toThrow('失败');

  // 已经有的文件不写，也不能说做好了：可能是上次留下的半截。
  await expect(tone('mono.wav', 1)).rejects.toThrow('已经有了');

  // 一直没有进展的停下，不会永远等着。
  const fake = at('fake');
  await mkdir(fake);
  await writeFile(join(fake, 'ffmpeg'), '#!/bin/sh\nexec sleep 60\n');
  await chmod(join(fake, 'ffmpeg'), 0o755);
  const { PATH } = process.env;
  process.env.PATH = `${fake}:${PATH}`;
  try {
    const stuck = { signal, threads: 2, stalledMs: 300 };
    await expect(encodePiece(piece, files, plan, at('stuck.mp4'), stuck)).rejects.toThrow(
      StalledError,
    );
  } finally {
    process.env.PATH = PATH;
  }
});

test('照 24 帧导出 24 帧的视频：裁在哪一帧就从哪一帧开始，中间一帧不重、一帧不少', async () => {
  await countingVideo('exact.mp4', 4);
  const video = (from: number, to: number) => ({
    ...{ kind: 'video' as const, jobId: '', mediaId: 'exact' },
    ...{ fromMs: msOfFrame(from, 24), toMs: msOfFrame(to, 24) },
  });
  // 每一个开头都不在整数毫秒上：第 7、13、31 帧。
  const cuts: [number, number][] = [
    [7, 30],
    [13, 20],
    [31, 72],
    [0, 11],
  ];
  let passed = 0;
  const shots = cuts.map(([from, to]) => {
    const startMs = msOfFrame(passed, 24);
    passed += to - from;
    return shot(startMs, msOfFrame(passed, 24), video(from, to));
  });
  const plan: ExportPlan = {
    ...{ ...base, frameRate: 24, durationMs: msOfFrame(passed, 24) },
    shots,
  };
  const output = await make('exact', plan, { exact: 'exact.mp4' });
  await requireFrames(output, passed);
  const wanted = cuts.flatMap(([from, to]) =>
    Array.from({ length: to - from }, (_, index) => from + index),
  );
  const shown = (await grays(output, '200:200:800:300')).map((gray) => Math.round((gray - 40) / 2));
  expect(shown).toEqual(wanted);
  const { stdout } = await run('ffprobe', [
    ...['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=r_frame_rate,nb_frames'],
    ...['-of', 'csv=p=0', output],
  ]);
  expect(stdout.trim()).toBe(`24/1,${passed}`);
});

test('片名：两头渐变，跨过换镜头的地方不断开，和预览用的同一条线', async () => {
  const title = {
    ...{ key: '片名', kind: 'title' as const, place: 'high' as const, lines: ['雨停之前'] },
    ...{ startMs: 500, endMs: 2500 },
  };
  const plan: ExportPlan = {
    ...{ ...base, frameRate: 24, durationMs: 3000, titles: [title] },
    shots: [shot(0, 1500, { kind: 'blank' }), shot(1500, 3000, { kind: 'blank' })],
  };
  const output = await make('title', plan, {});
  // make 里叠的是一块红色的，灰度约 63，全黑是 16。
  const picture = await grays(output, '100:60:900:220');
  expect(picture).toHaveLength(72);
  for (const [frame, gray] of picture.entries()) {
    const wanted = 16 + 47 * titleLevelAt(title, (frame * 1000) / 24);
    expect(Math.abs(gray - wanted), `第 ${frame} 帧`).toBeLessThan(5);
  }
});

test('音乐从成片的中间才开始：之前没有声音，从那一刻起正好是它的那一处', async () => {
  // 前两秒是 200 赫兹，后面是 800 赫兹。
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', 'sine=frequency=200:sample_rate=48000:duration=2'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=800:sample_rate=48000:duration=3'],
      ...['-filter_complex', '[0][1]concat=n=2:v=0:a=1[a]', '-map', '[a]', '-ac', '2'],
      ...['-map_metadata', '-1', '-fflags', '+bitexact', '-c:a', 'pcm_s16le', '-f', 'wav'],
    ],
    at('later.wav'),
  );
  const music = {
    ...{ mediaId: 'later', fromMs: 1000, startMs: 11_500, endMs: 14_000 },
    levels: [{ atMs: 11_500, level: 1 }],
  };
  const plan = { cues: [], music, durationMs: 15_000, frameRate: 24 as const };
  await mixSound(plan, () => at('later.wav'), at('later.f32'), signal);
  const bytes = await readFile(at('later.f32'));
  const samples = new Float32Array(Uint8Array.from(bytes).buffer);
  expect(samples).toHaveLength(15 * 48_000 * 2);
  /** 一小段里过了几次零，换成每秒几次。 */
  const pitch = (fromMs: number) => {
    let crossed = 0;
    for (let index = fromMs * 48; index < (fromMs + 250) * 48; index += 1) {
      if ((samples[index * 2] ?? 0) < 0 !== (samples[index * 2 + 2] ?? 0) < 0) crossed += 1;
    }
    return crossed * 2;
  };
  expect([0, 11_200, 11_500, 12_200, 12_550, 13_700, 14_100].map(pitch)).toEqual([
    ...[0, 0].map((one) => one),
    ...[200, 200].map((one) => expect.closeTo(one, -1)),
    ...[800, 800].map((one) => expect.closeTo(one, -1)),
    0,
  ]);
});
