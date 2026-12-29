import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDiskMediaStore,
  inspectAudioVideo,
  type MediaStore,
  runFfmpeg,
} from '@green-fruit/media';
import { type AspectRatio, SHOT_SIZES } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cutOut, type Layer } from '../src/simulated/cut-out.ts';
import { compose } from '../src/simulated/picture.ts';
import { renderVideo } from '../src/simulated/render.ts';
import { limitConcurrency } from '../src/simulated.ts';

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

test('按模型的清晰度画；不认识的清晰度直接报错，不猜', async () => {
  const images = [await save(studio()), await save(place())];
  const draw = (resolution: string) =>
    renderVideo(
      {
        ...{ jobId: '', prompt: PROMPT, durationSeconds: 4, aspectRatio: '16:9', images },
        audio: null,
      },
      0,
      media,
      new AbortController().signal,
      resolution,
    );
  const info = await inspectAudioVideo(await store(await draw('1080p')), 4000);
  expect(info).toMatchObject({ width: 1920, height: 1080 });
  await expect(draw('4K')).rejects.toThrow('4K');
});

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

test('每个镜头的候选用完一轮拍法之后，也和前面的都不一样', async () => {
  const paths = [await save(studio()), await save(place())].map((id) => media.localPath(id));
  const direction = {
    ...{ people: [{ front: 0 }], place: 1, size: 'wide' as const },
    ...{ move: 'static' as const, rain: false },
  };
  const pictures = await Promise.all(
    Array.from({ length: 30 }, async (_, take) => {
      const { scene } = await compose(paths, direction, { width: 96, height: 170 }, take);
      return scene.data.toString('base64');
    }),
  );
  expect(new Set(pictures).size).toBe(30);
});

test('不管什么景别、几个人、取景远还是近，脸都在画面里，人不悬在半空', async () => {
  const GREEN: Color = [30, 170, 40];
  const YELLOW: Color = [230, 200, 20];
  /** 绿色的头，中间一条黄色是眼睛，下面是红色的身体。head 是头占整个人的多少。 */
  const person = (head: number, bottom: number) =>
    draw(100, 150, (x, y) => {
      const part = (y - 0.1) / (bottom - 0.1);
      if (part < 0 || part > 1 || Math.abs(x - 0.5) > 0.15) return WALL;
      if (part > head) return RED;
      return Math.abs(part / head - 0.65) < 0.12 ? YELLOW : GREEN;
    });
  const paths = [
    await save(person(0.17, 0.95)),
    await save(person(0.5, 1)),
    await save(place()),
  ].map((id) => media.localPath(id));
  const isGreen = ([r, g, b]: Color) => g > r * 1.6 && g > b * 1.6;
  const isYellow = ([r, g, b]: Color) => r > b * 2 && g > b * 2;

  const wrong: string[] = [];
  for (const [width, height] of [
    [192, 342],
    [342, 192],
  ] as const) {
    for (const size of SHOT_SIZES) {
      for (const count of [1, 2, 3, 6]) {
        for (const take of [0, 2, 4, 7]) {
          const { scene, people } = await compose(
            paths,
            {
              people: Array.from({ length: count }, () => ({ front: 0, face: 1 })),
              ...{ place: 2, size, move: null, rain: false },
            },
            { width, height },
            take,
          );
          const { data } = people ?? scene;
          const colorsAt = (x: number) =>
            Array.from({ length: height }, (_, y) => {
              const at = (y * width + Math.round(x)) * 4;
              return [...data.subarray(at, at + 3)] as Color;
            });
          // 每个人的头中间那一列。人物可能左右错开一点，所以找眼睛最多的几列，取中间那列。
          for (let index = 0; index < count; index += 1) {
            const slot = width / count;
            const columns = Array.from({ length: 21 }, (_, step) =>
              colorsAt(Math.min(width - 1, slot * (index + 0.25 + step * 0.025))),
            );
            const counts = columns.map((column) => column.filter(isYellow).length);
            const clear = columns.filter((_, at) => (counts[at] ?? 0) >= Math.max(...counts) - 1);
            const best = clear[Math.floor(clear.length / 2)] as Color[];
            const eyes = best.findIndex(isYellow);
            const head = best.findIndex((color) => isGreen(color) || isYellow(color));
            const feet = best.findLastIndex(isReddish);
            const label = `${width}×${height} ${size} ${count} 人，第 ${take + 1} 个`;
            // 镜头推近时四边最多切掉 6%。标记在右上角，占到 10%。
            if (eyes < height * (height > width ? 0.1 : 0.06)) wrong.push(`${label}：看不到眼睛`);
            const mayCut = size === 'extreme_close' && count === 1;
            if (!mayCut && head < height * 0.025) wrong.push(`${label}：头不完整`);
            if (feet < height * 0.88 && size !== 'extreme_close' && size !== 'close') {
              wrong.push(`${label}：悬在半空`);
            }
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test('同时只做这么多件，其余的按顺序等；等的时候中断就不再做', async () => {
  const limit = limitConcurrency(2);
  const done: number[] = [];
  let [running, most] = [0, 0];
  const work = (index: number) => async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    done.push(index);
    if (index === 1) throw new Error('失败的也要让出名额');
  };
  const cancelled = new AbortController();
  const keep = new AbortController().signal;
  const all = Array.from({ length: 6 }, (_, index) =>
    limit(work(index), index === 3 ? cancelled.signal : keep).catch((error) => error),
  );
  cancelled.abort(new Error('停止'));
  const results = await Promise.all(all);
  expect(most).toBe(2);
  expect(done).toEqual([0, 1, 2, 4, 5]);
  expect(results.map((result) => result?.message)).toEqual([
    undefined,
    '失败的也要让出名额',
    undefined,
    '停止',
    undefined,
    undefined,
  ]);
});
