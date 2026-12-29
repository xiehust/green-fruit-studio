import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDiskMediaStore,
  inspectAudioVideo,
  type MediaStore,
  runFfmpeg,
} from '@green-fruit/media';
import type { AspectRatio } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cutOut, type Layer } from '../src/simulated/cut-out.ts';
import { renderVideo } from '../src/simulated/render.ts';

// 每个用例都要运行几次 FFmpeg，机器忙的时候比较慢。
vi.setConfig({ testTimeout: 60_000 });

type Color = [number, number, number];
const BLUE: Color = [40, 70, 160];
const RED: Color = [190, 40, 40];
const WALL: Color = [226, 230, 236];

let directory: string;
let media: MediaStore;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-picture-'));
  media = await createDiskMediaStore(directory);
});
afterEach(() => rm(directory, { recursive: true }));

/** 一张图：每个像素的颜色由 paint 决定。 */
function draw(width: number, height: number, paint: (x: number, y: number) => number[]): Layer {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set(paint(x / width, y / height), (y * width + x) * 4);
  }
  return { data, width, height };
}
const save = async (layer: Layer) => {
  const id = crypto.randomUUID();
  const { width, height } = layer;
  const png = await sharp(layer.data, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  await media.write(id, png);
  return id;
};
/** 影棚背景前面的一个红色的人，背景从上到下慢慢变暗。 */
const isPerson = (x: number, y: number) => Math.abs(x - 0.5) < 0.2 && y > 0.15;
const studio = () =>
  draw(400, 600, (x, y) => (isPerson(x, y) ? RED : WALL.map((value) => value - y * 24)));
const place = (color = BLUE) => draw(600, 600, () => color);

const store = async (video: Buffer) => {
  const path = join(directory, `${crypto.randomUUID()}.mp4`);
  await writeFile(path, video);
  return path;
};

const PROMPT = [
  '@图片1（正面）是人物1的人物参考，锁定脸。',
  '@图片2（全景）是场景参考，锁定空间。',
  '0–4 秒：近景。画面里有人物1。站着。',
].join('\n');

async function render(
  images: string[],
  { prompt = PROMPT, take = 0, aspectRatio = '9:16' as AspectRatio } = {},
) {
  const video = await renderVideo(
    { jobId: '', prompt, durationSeconds: 4, aspectRatio, images, audio: null },
    take,
    media,
    new AbortController().signal,
  );
  const source = await store(video);
  const info = await inspectAudioVideo(source, 4000);
  /** 第几秒的画面，坐标是相对画面的比例。 */
  const frameAt = async (seconds: number) => {
    const path = join(directory, `${crypto.randomUUID()}.png`);
    await runFfmpeg(['-ss', String(seconds), '-i', source, '-frames:v', '1'], path);
    const { data, info } = await sharp(path)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const colorAt = (x: number, y: number) => {
      const at = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 3;
      return [...data.subarray(at, at + 3)] as Color;
    };
    return { data, colorAt };
  };
  return { info, frameAt };
}
const isReddish = ([r, g, b]: Color) => r > g * 2 && r > b * 2;
const isBluish = ([r, , b]: Color) => b > r * 2;

test.each<[AspectRatio, number, number]>([
  ['9:16', 768, 1366],
  ['16:9', 1366, 768],
])(
  '%s：地点图铺满画面，人物抠出来放在前面，角落里标明是模拟的',
  async (aspectRatio, width, height) => {
    const { info, frameAt } = await render([await save(studio()), await save(place())], {
      aspectRatio,
    });
    expect(info).toMatchObject({ contentType: 'video/mp4', durationMs: 4000, width, height });
    const { colorAt } = await frameAt(2);
    for (const [x, y] of [
      [0.02, 0.02],
      [0.02, 0.5],
      [0.98, 0.3],
      [0.5, 0.03],
    ] as const) {
      expect([x, y, isBluish(colorAt(x, y))]).toEqual([x, y, true]);
    }
    expect(isReddish(colorAt(0.5, 0.7))).toBe(true);
    // 标记只占右上角：里面有白字，画面下方什么都不加。
    const bright = (left: number, right: number, top: number, bottom: number) => {
      let count = 0;
      for (let y = top; y < bottom; y += 0.001) {
        for (let x = left; x < right; x += 0.002) if (Math.min(...colorAt(x, y)) > 190) count += 1;
      }
      return count;
    };
    expect(bright(0.6, 1, 0, 0.18)).toBeGreaterThan(50);
    expect(bright(0, 0.6, 0, 1) + bright(0.6, 1, 0.18, 1)).toBe(0);
  },
);

test('同一个镜头的几个候选看得出差别，每个都在缓慢移动', async () => {
  const landmark = draw(600, 600, (x) => (Math.floor(x * 12) % 2 ? BLUE : [20, 30, 70]));
  const images = [await save(studio()), await save(landmark)];
  const difference = (one: Buffer, other: Buffer) => {
    let sum = 0;
    for (let at = 0; at < one.length; at += 1) {
      sum += Math.abs((one[at] as number) - (other[at] as number));
    }
    return sum / one.length;
  };
  const takes = await Promise.all(
    [0, 1, 2].map(async (take) => {
      const { frameAt } = await render(images, { take });
      const [start, end] = await Promise.all([frameAt(0), frameAt(3.95)]);
      expect(difference(start.data, end.data)).toBeGreaterThan(3);
      return start.data;
    }),
  );
  const [first, second, third] = takes as [Buffer, Buffer, Buffer];
  for (const [one, other] of [
    [first, second],
    [second, third],
    [first, third],
  ] as const) {
    expect(difference(one, other)).toBeGreaterThan(8);
  }
});

test('声音就是送来的整段配音；没有配音时是静音', async () => {
  const wav = join(directory, 'speech.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300:duration=4'], wav);
  const audio = crypto.randomUUID();
  await media.write(audio, await readFile(wav));
  const images = [await save(studio()), await save(place())];
  const loudness = async (audio: string) => {
    const video = await renderVideo(
      {
        jobId: '',
        prompt: PROMPT,
        durationSeconds: 4,
        aspectRatio: '9:16',
        images,
        audio: audio || null,
      },
      0,
      media,
      new AbortController().signal,
    );
    const raw = join(directory, `${crypto.randomUUID()}.s16le`);
    await runFfmpeg(['-i', await store(video), '-map', '0:a', '-ac', '1', '-f', 's16le'], raw);
    const samples = await readFile(raw);
    let most = 0;
    for (let at = 0; at + 1 < samples.length; at += 2) {
      most = Math.max(most, Math.abs(samples.readInt16LE(at)));
    }
    return most;
  };
  expect(await loudness(audio)).toBeGreaterThan(1000);
  expect(await loudness('')).toBe(0);
});

test('背景复杂的照片抠不出人，整张放在前面，不会缺一块', async () => {
  const noisy = draw(400, 600, (x, y) =>
    isPerson(x, y) ? RED : [(x * 900) % 255, (y * 1700) % 255, ((x + y) * 1300) % 255],
  );
  expect(cutOut(noisy)).toBeNull();
  const { frameAt } = await render([await save(noisy), await save(place())]);
  const { colorAt } = await frameAt(1);
  expect(isReddish(colorAt(0.5, 0.6))).toBe(true);
  expect(isBluish(colorAt(0.03, 0.5))).toBe(true);
});

test('没有参考图、纯色的图和已经透明的图都能合成', async () => {
  const flat = await save(draw(300, 300, () => RED));
  const clear = draw(400, 600, (x, y) => (isPerson(x, y) ? [...RED, 255] : [0, 0, 0, 0]));
  const [empty, solid, transparent] = await Promise.all([
    render([], { prompt: '' }),
    render([flat, flat]),
    render([await save(clear), await save(place())]),
  ]);
  for (const { info } of [empty, solid, transparent]) {
    expect(info).toMatchObject({ durationMs: 4000, width: 768, height: 1366 });
  }
  const { colorAt } = await transparent.frameAt(1);
  expect([isReddish(colorAt(0.5, 0.7)), isBluish(colorAt(0.03, 0.5))]).toEqual([true, true]);
});

test('抠图：背景有渐变也能去掉，和背景接近的浅色衣服、角落里的字不受影响', () => {
  const figure = cutOut(
    draw(400, 600, (x, y) => {
      const outline = Math.abs(Math.abs(x - 0.5) - 0.2) < 0.012 && y > 0.15;
      if (outline || (Math.abs(y - 0.15) < 0.008 && Math.abs(x - 0.5) < 0.2)) return [30, 30, 40];
      if (isPerson(x, y)) return [228, 231, 236];
      if (x > 0.85 && x < 0.95 && y > 0.03 && y < 0.06) return [90, 90, 90];
      return WALL.map((value) => value - y * 24);
    }),
  );
  const opacityAt = (x: number, y: number) =>
    figure?.data[(Math.floor(y * 600) * 400 + Math.floor(x * 400)) * 4 + 3];
  expect(figure?.cropped).toBe(true);
  expect(opacityAt(0.5, 0.5)).toBe(255);
  expect([opacityAt(0.1, 0.5), opacityAt(0.9, 0.045), opacityAt(0.5, 0.05)]).toEqual([0, 0, 0]);
});
