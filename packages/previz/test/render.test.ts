import { expect, test, vi } from 'vitest';
import { createRenderer } from '../src/index.ts';
import { drawFrames } from '../src/node.ts';
import { make } from './support.ts';

vi.setConfig({ testTimeout: 60_000 });
const SIZE = { width: 224, height: 128 };
type Pixels = ArrayLike<number>;
const at = (pixels: Pixels, x: number, y: number) => {
  const start = (y * SIZE.width + x) * 4;
  return [pixels[start], pixels[start + 1], pixels[start + 2]] as [number, number, number];
};
const isOrange = ([r, g, b]: [number, number, number]) => r > g + 30 && g > b + 15;
const isBlue = ([r, , b]: [number, number, number]) => b > r + 40;
const count = (pixels: Pixels, test: (color: [number, number, number]) => boolean) => {
  let found = 0;
  for (let y = 0; y < SIZE.height; y += 1) {
    for (let x = 0; x < SIZE.width; x += 1) if (test(at(pixels, x, y))) found += 1;
  }
  return found;
};

test('近的挡住远的，颜色分得清谁是谁', async () => {
  const scene = (front: string, back: string) =>
    make(
      `person('前', { color: '${front}', at: [0, 1] }); person('后', { color: '${back}', at: [0, -1] })
       camera(1, { look: [0, 1, 0], distance: 6 })`,
      1,
    );
  const [one, other] = [await scene('orange', 'blue'), await scene('blue', 'orange')];
  const shown = createRenderer(one.track, SIZE).draw(0).slice();
  const swapped = createRenderer(other.track, SIZE).draw(0).slice();
  expect(count(shown, isOrange)).toBeGreaterThan(count(shown, isBlue) * 2);
  expect(count(swapped, isBlue)).toBeGreaterThan(count(swapped, isOrange) * 2);
});

test('地上有影子，跳起来影子离开脚', async () => {
  const { track } = await make(
    `person('甲').jump([0, 2], { up: 1.5 })\ncamera(1, { look: [0, 1.4, 0], distance: 7, height: 3 })`,
    2,
  );
  const renderer = createRenderer(track, SIZE);
  /** 比地面暗很多的灰色。 */
  const shadow = ([r, g, b]: [number, number, number]) =>
    Math.max(r, g, b) - Math.min(r, g, b) < 12 && r > 60 && r < 150;
  expect(count(renderer.draw(0), shadow)).toBeGreaterThan(40);
  const empty = await make('camera(1, { look: [0, 1.4, 0], distance: 7, height: 3 })', 2);
  expect(count(createRenderer(empty.track, SIZE).draw(0), shadow)).toBe(0);
});

test('网页上画的，和后台几个线程一起画的，一个点都不差', async () => {
  const { track, bytes } = await make(
    `const a = person('甲', { at: [-1, 0] }); a.hold('staff', { hands: 2 }); a.run([0, 1], [1, 0]); rocks([-4, -4], [4, -3])
     camera(1, { look: a, angle: 20 })`,
    1,
  );
  const own = createRenderer(track, { ...SIZE, fine: true });
  const frames = [3, 9, 15, 21, 2];
  const drawn: Uint8Array[] = [];
  for await (const pixels of drawFrames(
    bytes,
    SIZE,
    frames.map((frame) => ({ frame })),
    { threads: 3 },
  )) {
    drawn.push(pixels);
  }
  expect(drawn).toHaveLength(5);
  for (const [index, frame] of frames.entries()) {
    expect(Buffer.compare(Buffer.from(own.draw(frame)), Buffer.from(drawn[index] ?? []))).toBe(0);
  }
});

test('可以从别的地方看，也能另外加进机位的标记', async () => {
  const { track } = await make(`person('甲')\ncamera(1, { look: [0, 1, 0], distance: 20 })`, 1);
  const renderer = createRenderer(track, SIZE);
  const far = count(renderer.draw(0), isOrange);
  const near = { at: [0, 1, 3], look: [0, 1, 0], roll: 0, view: 54 } as const;
  expect(count(renderer.draw(0, near), isOrange)).toBeGreaterThan(far * 5);
  const mark = {
    part: { shape: 'box', size: [1, 1, 1], color: 0x3f74c9 },
    numbers: [1.2, 1, 0, 0, 0, 0, 1, 1],
  } as const;
  expect(count(renderer.draw(0, near), isBlue)).toBe(0);
  expect(count(renderer.draw(0, near, [mark]), isBlue)).toBeGreaterThan(200);
});
