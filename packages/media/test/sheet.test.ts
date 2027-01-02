import sharp from 'sharp';
import { expect, test } from 'vitest';
import { composeSheet } from '../src/index.ts';

const GRAY = 128;
const plain = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: GRAY, g: GRAY, b: GRAY } } })
    .png()
    .toBuffer();
interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}
const pixelsOf = (sheet: Buffer, area: Area) =>
  sharp(sheet).extract(area).greyscale().raw().toBuffer();
const whiteIn = async (sheet: Buffer, area: Area) =>
  (await pixelsOf(sheet, area)).filter((value) => value > 200).length;
const sizeOf = async (sheet: Buffer) => {
  const { width, height } = await sharp(sheet).metadata();
  return { width, height };
};

test('每一格上面都写着自己是第几张，一点画面都不挡；字不一样，画出来就不一样', async () => {
  const image = await plain(256, 448);
  const labels = ['镜头 1 · 第 0 张', '镜头 1 · 第 1 张', '镜头 1 · 第 2 张'];
  const tiles = labels.map((label) => ({ image, label }));
  const sheet = await composeSheet([
    { tiles, height: 448 },
    { tiles, height: 448 },
  ]);
  const { width, height } = await sizeOf(sheet);
  const strip = (height - 2 * 8 - 24) / 2 - 448;
  expect(width).toBe(8 + 3 * 264);
  expect(strip).toBeGreaterThan(20);
  for (const top of [8, 8 + strip + 448 + 24]) {
    const tags: Buffer[] = [];
    for (const [index, label] of labels.entries()) {
      const area = { left: 8 + index * 264, top, width: 256, height: strip };
      expect(await whiteIn(sheet, area), label).toBeGreaterThan(100);
      tags.push(await pixelsOf(sheet, area));
      const picture = await pixelsOf(sheet, { ...area, top: top + strip + 4, height: 440 });
      // 压成 JPEG 会差一点点。
      expect(picture.every((value) => Math.abs(value - GRAY) < 12)).toBe(true);
    }
    expect(tags[1]?.equals(tags[2] as Buffer)).toBe(false);
  }
});

test('格子很窄时字缩小，写不到旁边去；整张图大，字也大', async () => {
  const [narrow, wide] = [await plain(60, 320), await plain(570, 320)];
  const label = '候选 12 · 10.5 秒';
  const sheet = await composeSheet([
    {
      tiles: [
        { image: narrow, label },
        { image: narrow, label: '' },
      ],
      height: 320,
    },
  ]);
  const { width, height } = await sizeOf(sheet);
  expect(width).toBe(8 + 2 * 68);
  const strip = { left: 8, top: 8, width: 60, height: height - 16 - 320 };
  expect(await whiteIn(sheet, strip)).toBeGreaterThan(10);
  expect(await whiteIn(sheet, { ...strip, left: 72 })).toBe(0);

  const tiles = Array.from({ length: 4 }, () => ({ image: wide, label }));
  const large = await composeSheet(tiles.map(() => ({ tiles, height: 320 })));
  const small = await composeSheet([{ tiles: [{ image: wide, label }], height: 320 }]);
  const stripOf = (total: number, rows: number) => (total - 16 - 24 * (rows - 1)) / rows - 320;
  expect(stripOf((await sizeOf(large)).height, 4)).toBeGreaterThan(
    1.5 * stripOf((await sizeOf(small)).height, 1),
  );
});
