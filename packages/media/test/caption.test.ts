import sharp from 'sharp';
import { expect, test } from 'vitest';
import { captionBox, labelBox } from '../../shared/src/index.ts';
import { drawCaption, drawLabel } from '../src/index.ts';

/** 白字占的范围，和它有多少像素。 */
async function lettersIn(png: Buffer) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const box = { left: info.width, right: 0, top: info.height, bottom: 0, count: 0 };
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const at = (y * info.width + x) * 4;
      if ((data[at] ?? 0) < 200 || (data[at + 3] ?? 0) < 200) continue;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
      box.count += 1;
    }
  }
  return { ...box, width: info.width, height: info.height };
}

test('字在中间，四周不出边；一行的和两行的都一样', async () => {
  for (const lines of [['你来了。'], ['末班车，还有七分钟', '“OK”，gy龘😀']]) {
    const found = await lettersIn(await drawCaption(lines, '9:16', 'large'));
    const box = captionBox('9:16', { size: 'large', place: 'low' }, lines.length);
    expect([found.width, found.height]).toEqual([box.width, box.height]);
    // 句号右边是空的，所以左右可以差一点。
    expect(Math.abs((found.left + found.right) / 2 - 540)).toBeLessThan(30);
    expect(found.top).toBeGreaterThan(8);
    expect(found.bottom).toBeLessThan(found.height - 8);
    expect(found.left).toBeGreaterThan(130);
  }
});

test('每种字都真的画了出来，画得一样；字体里没有的画成方框，不会空着', async () => {
  const count = async (text: string) =>
    (await lettersIn(await drawCaption([text], '16:9', 'medium'))).count;
  for (const text of ['中', 'W', '？', '…', '😀', '👨‍👩‍👧', '𠮷']) {
    expect(await count(text), text).toBeGreaterThan(20);
  }
  expect(await count('你你')).toBeCloseTo(2 * (await count('你')), -2);
  const twice = [
    await drawCaption(['你'], '16:9', 'small'),
    await drawCaption(['你'], '16:9', 'small'),
  ];
  expect(twice[0]?.equals(twice[1] as Buffer)).toBe(true);
});

test('万一比一行还宽，缩小，不画到外面去', async () => {
  const { left, right } = await lettersIn(await drawCaption(['龘'.repeat(40)], '9:16', 'medium'));
  expect(left).toBeGreaterThan(130);
  expect(right).toBeLessThan(950);
});

test('“AI 生成”和写好的大小一样', async () => {
  const found = await lettersIn(await drawLabel('9:16'));
  const { width, height } = labelBox('9:16');
  expect([found.width, found.height]).toEqual([width, height]);
  expect(found.count).toBeGreaterThan(200);
});
