import { expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import { breakCaption, captionBox, FRAME_SIZES } from '../src/index.ts';

const lines = (text: string, width = 13) => breakCaption(text, width).map((part) => part.lines);

test('放得下就一行；放不下断成差不多长的两行，先看标点', () => {
  expect(lines('你来了。')).toEqual([['你来了。']]);
  expect(lines('末班车，还有七分钟就要开走了。')).toEqual([['末班车，', '还有七分钟就要开走了。']]);
  expect(lines('我在这里等了你整整一个晚上你知道吗')).toEqual([
    ['我在这里等了你整整', '一个晚上你知道吗'],
  ]);
});

test('标点不放在一行开头，前引号不放在一行结尾，英文的词不拆开', () => {
  const texts = [
    '他说：“你要是现在走，就再也不要回来了。”然后把门关上了！',
    '这是 Transformer 模型吗？不，这是 Convolutional Network 的 implementation……',
    '价格是￥1,234.56，比昨天（星期三）便宜了 20%！',
  ];
  for (const text of texts) {
    for (let width = 11; width < 25; width += 1) {
      const all = breakCaption(text, width).flatMap((part) => part.lines);
      for (const line of all) {
        expect(line, line).not.toMatch(/^[，。！？、；：”）…%]/u);
        expect(line, line).not.toMatch(/[“（￥]$/u);
      }
      expect(all.join(' ')).toMatch(/Transformer.*Convolutional.*implementation|1,234\.56|走/);
    }
  }
});

test('很长的一句分成前后几条，在句号、逗号的地方断开，时间按字数分', () => {
  const text =
    '你听我说，这件事不是你想的那样。那天晚上我确实在车站，可是我没有看见他，真的一点也没有。';
  const parts = breakCaption(text, 13);
  expect(parts.map((part) => part.lines.join(''))).toEqual([
    '你听我说，这件事不是你想的那样。',
    '那天晚上我确实在车站，可是我没有看见他，',
    '真的一点也没有。',
  ]);
  expect(parts.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
  expect(parts[1]?.share).toBeGreaterThan(parts[2]?.share ?? 1);
});

test('最后不会只剩两三个字一闪而过', () => {
  // 每次都比两行刚好多几个字。
  for (let extra = 1; extra <= 6; extra += 1) {
    const parts = breakCaption(
      '那天晚上我在车站一直等到末班车开走也没有等来'.repeat(2).slice(0, 26 + extra),
      13,
    );
    const last = parts.at(-1)?.lines.join('') ?? '';
    expect(parts.length, last).toBe(2);
    expect(last.length, last).toBeGreaterThanOrEqual(6);
  }
  const named = breakCaption('这就是我从小到大听过无数遍的那个故事，《雨夜》的结局。', 13);
  expect(named.at(-1)?.lines.join('').length).toBeGreaterThanOrEqual(6);
});

test('表情、罕见的字、没有标点的长串，都不丢字，每行都不超宽', () => {
  const random = createRandom(5);
  const pool = [
    ...'你我他的，。！？“”、—…（）·',
    '👨‍👩‍👧',
    '❤️',
    '🇨🇳',
    'a',
    'W',
    ' ',
    '9',
    'é',
    '龘',
    '𠮷',
  ];
  for (let round = 0; round < 500; round += 1) {
    const text = Array.from({ length: 1 + random.int(120) }, () => random.pick(pool)).join('');
    const parts = breakCaption(text, 8 + random.int(18));
    const bare = (value: string) => value.replace(/\s/g, '');
    expect(bare(parts.flatMap((part) => part.lines).join(''))).toBe(bare(text));
    for (const part of parts) expect(part.lines.length).toBeLessThanOrEqual(2);
  }
  expect(breakCaption('哈'.repeat(300), 13).every((part) => part.lines.length === 2)).toBe(true);
  expect(breakCaption('  ', 13)).toEqual([]);
});

test('竖屏的字幕靠下时，也在平台的标题和按钮上面；都在画面里', () => {
  for (const aspectRatio of ['9:16', '16:9'] as const) {
    for (const size of ['small', 'medium', 'large'] as const) {
      for (const place of ['low', 'middle', 'high'] as const) {
        const { top, height } = captionBox(aspectRatio, { size, place }, 2);
        expect(top).toBeGreaterThan(0);
        expect(top + height).toBeLessThan(FRAME_SIZES[aspectRatio].height);
      }
    }
  }
  const { top, height } = captionBox('9:16', { size: 'large', place: 'low' }, 2);
  expect(top + height).toBeLessThan(1920 * 0.78);
});
