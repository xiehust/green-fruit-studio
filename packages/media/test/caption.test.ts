import sharp from 'sharp';
import { expect, test } from 'vitest';
import {
  ASPECT_RATIOS,
  captionBox,
  labelBox,
  TITLE_KINDS,
  TITLE_PLACES,
  titleBox,
} from '../../shared/src/index.ts';
import { drawCaption, drawLabel, drawTitle } from '../src/index.ts';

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

test('同样的字放在第几行都一样宽、一样大：第二行没有拉散，也没有缩小', async () => {
  const text = '末班车还有七分钟';
  for (const size of ['small', 'medium', 'large'] as const) {
    const wide = async (lines: string[]) => {
      const { left, right, count } = await lettersIn(await drawCaption(lines, '9:16', size));
      return { width: right - left, count };
    };
    const [alone, second] = [await wide([text]), await wide(['你', text])];
    // 位置不一定正好在整个像素上，差一个不算。
    expect(Math.abs(second.width - alone.width), size).toBeLessThanOrEqual(1);
    // 上面多了一个“你”，字的大小不变，所以只多一点。
    expect(second.count / alone.count, size).toBeCloseTo(
      1 + (await wide(['你'])).count / alone.count,
      1,
    );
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

/** 每个像素叠在 background 上之后有多亮，和字（最亮的）差多少。 */
async function contrastOn(png: Buffer, background: string) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const flat = await sharp(png).flatten({ background }).greyscale().raw().toBuffer();
  const around: number[] = [];
  for (let y = 2; y < info.height - 2; y += 1) {
    for (let x = 2; x < info.width - 2; x += 1) {
      const at = y * info.width + x;
      const isLetter = (one: number) =>
        (data[one * 4] ?? 0) > 200 && (data[one * 4 + 3] ?? 0) > 230;
      // 字外面三个像素以内的。
      const isNear = [-3, 3, -3 * info.width, 3 * info.width].some((step) => isLetter(at + step));
      if (!isLetter(at) && isNear) around.push(flat[at] ?? 0);
    }
  }
  const middle = around.sort((a, b) => a - b)[Math.floor(around.length / 2)] ?? 255;
  return 250 - middle;
}

test('片名和名单：横屏竖屏、每个位置都画在画面里面；白的背景上字的四周也压得暗', async () => {
  for (const aspect of ASPECT_RATIOS) {
    for (const kind of TITLE_KINDS) {
      for (const place of TITLE_PLACES) {
        const lines =
          kind === 'title' ? ['雨停之前'] : ['作曲、演唱：某某', '出品：示例工作室', '谢谢观看'];
        const png = await drawTitle(lines, aspect, { kind, place });
        const found = await lettersIn(png);
        const box = titleBox(aspect, { kind, place }, lines.length);
        const name = `${aspect} ${kind} ${place}`;
        expect([found.width, found.height], name).toEqual([box.width, box.height]);
        expect(found.left, name).toBeGreaterThan(40);
        expect(found.right, name).toBeLessThan(box.width - 40);
        expect(found.top, name).toBeGreaterThan(10);
        expect(found.bottom, name).toBeLessThan(box.height - 10);
        if (place === 'left') expect(found.left, name).toBeLessThan(box.width * 0.15);
        if (place === 'middle' && kind === 'title') {
          expect(Math.abs((found.left + found.right) / 2 - box.width / 2), name).toBeLessThan(20);
        }
      }
    }
  }
  const png = await drawTitle(['雨停之前'], '16:9', { kind: 'title', place: 'middle' });
  expect(await contrastOn(png, '#ffffff')).toBeGreaterThan(120);
});

test('片名太长时整块缩小，不画到外面去', async () => {
  const png = await drawTitle(['很长很长的片名'.repeat(6)], '9:16', {
    kind: 'title',
    place: 'low',
  });
  const { left, right } = await lettersIn(png);
  expect(left).toBeGreaterThan(100);
  expect(right).toBeLessThan(980);
});
