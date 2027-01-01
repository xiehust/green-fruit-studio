import { SAMPLE_SCRIPT, splitParagraphs } from '@green-fruit/shared';
import { expect, test, vi } from 'vitest';
import { documentXml, docxOf, makeDocx, zip } from '../../../test/support/docx.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { readUploadedScript } from '../src/script-file-thread.ts';
import { readScriptFile } from '../src/script-files.ts';

// 有几条一直在算，GitHub 的机器忙起来会比平常慢七八倍。
vi.setConfig({ testTimeout: 90_000 });

const contentOf = async (bytes: Buffer, name: string) =>
  (await readScriptFile(bytes, name)).content;

test('docx、txt 和 md 读出来的文字和原文一样', async () => {
  for (const text of Object.values(SCRIPTS)) {
    expect(await contentOf(makeDocx(text), '剧本.docx')).toBe(text);
    expect(await contentOf(Buffer.from(text), '剧本.txt')).toBe(text);
    expect(await contentOf(Buffer.from(text), '剧本.MD')).toBe(text);
  }
});

/** 用系统的 TextDecoder 反过来查，得到编码后的内容，不用另外的库。 */
function encode(text: string, encoding: 'gbk' | 'big5'): Buffer {
  const decoder = new TextDecoder(encoding);
  const table = new Map<string, number[]>();
  for (let high = 0x81; high <= 0xfe; high += 1) {
    for (let low = 0x40; low <= 0xfe; low += 1) {
      const character = decoder.decode(Uint8Array.of(high, low));
      if ([...character].length === 1 && character !== '\ufffd' && !table.has(character)) {
        table.set(character, [high, low]);
      }
    }
  }
  return Buffer.from(
    [...text].flatMap((character) => {
      const code = character.charCodeAt(0);
      const bytes = code < 0x80 ? [code] : table.get(character);
      if (!bytes) throw new Error(`${encoding} 里没有 ${character}`);
      return bytes;
    }),
  );
}

test('txt 认得 GBK、Big5、UTF-16 和带标记的 UTF-8', async () => {
  const text = SAMPLE_SCRIPT.text;
  expect(await contentOf(encode(text, 'gbk'), '剧本.txt')).toBe(text);
  const traditional = SCRIPTS.繁體 ?? '';
  expect(await contentOf(encode(traditional, 'gbk'), '剧本.txt')).toBe(traditional);
  expect(await contentOf(encode(traditional, 'big5'), '剧本.txt')).toBe(traditional);
  expect(await contentOf(Buffer.from(`\ufeff${text}`), '剧本.txt')).toBe(text);
  expect(await contentOf(Buffer.from(`\ufeff${text}`, 'utf16le'), '剧本.txt')).toBe(text);
  const bigEndian = Buffer.from(`\ufeff${text}`, 'utf16le').swap16();
  expect(await contentOf(bigEndian, '剧本.txt')).toBe(text);
});

test('docx：换行、制表符、修订、文本框和没有导入的内容', async () => {
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const file = docxOf(
    documentXml(`
      <w:p>${run('第一行')}<w:r><w:br/></w:r>${run('第二行')}<w:r><w:tab/></w:r>${run('后面')}</w:p>
      <w:p>${run('留下')}<w:del><w:r><w:delText>删掉</w:delText></w:r></w:del><w:moveFrom>${run('移走')}</w:moveFrom><w:ins>${run('加上')}</w:ins></w:p>
      <w:p><mc:AlternateContent><mc:Choice><w:txbxContent><w:p>${run('文本框')}</w:p></w:txbxContent></mc:Choice><mc:Fallback><w:p>${run('文本框')}</w:p></mc:Fallback></mc:AlternateContent>${run('外面')}</w:p>
      <w:p><w:pPr><w:numPr/></w:pPr>${run('A &amp; B &lt;C&gt;')}<w:r><w:drawing/><w:footnoteReference/></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p>${run('格子一')}</w:p></w:tc><w:tc><w:p>${run('格子二')}</w:p></w:tc></w:tr></w:tbl>`),
  );
  const { content, notes } = await readScriptFile(file, '剧本.docx');
  expect(splitParagraphs(content)).toEqual([
    '第一行',
    '第二行\t后面',
    '留下加上',
    '文本框',
    '外面',
    'A & B <C>',
    '格子一',
    '格子二',
  ]);
  expect(notes).toEqual(['自动编号', '图片', '脚注和尾注']);
});

test('外部实体、自定义实体和 DOCTYPE 都不收', async () => {
  const attacks = [
    '<!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///etc/passwd">]>',
    '<!DOCTYPE w:document SYSTEM "http://127.0.0.1:1/evil.dtd">',
    '<!DOCTYPE w:document [<!ENTITY a "哈哈"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>',
  ];
  for (const doctype of attacks) {
    const file = docxOf(documentXml('<w:p><w:r><w:t>&x;&b;</w:t></w:r></w:p>', doctype));
    await expect(readScriptFile(file, '剧本.docx')).rejects.toThrow('不安全的内容');
  }
  const unknown = docxOf(documentXml('<w:p><w:r><w:t>&x;</w:t></w:r></w:p>'));
  await expect(readScriptFile(unknown, '剧本.docx')).rejects.toThrow('打不开');
});

test('压缩炸弹：不管有没有谎报大小，都在上限处停下', async () => {
  // 除了太大，别的都正确，所以只有大小的上限能挡住它。
  const textOf = (megabytes: number) =>
    documentXml(`<w:p><w:r><w:t>${'x'.repeat(megabytes * 1024 * 1024)}</w:t></w:r></w:p>`);
  expect((await contentOf(docxOf(textOf(19)), '剧本.docx')).length).toBe(19 * 1024 * 1024);
  await expect(readScriptFile(docxOf(textOf(20)), '剧本.docx')).rejects.toThrow('解压之后太大');

  const bomb = Buffer.from(textOf(200));
  for (const [claimedSize, message] of [
    [bomb.length, '解压之后太大'],
    [1000, '打不开'],
  ] as const) {
    const file = zip([{ name: 'word/document.xml', content: bomb, claimedSize }]);
    expect(file.length).toBeLessThan(1024 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    await expect(readScriptFile(file, '剧本.docx')).rejects.toThrow(message);
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(100 * 1024 * 1024);
  }
  const crowded = zip(
    Array.from({ length: 6000 }, (_, index) => ({ name: `word/${index}.xml`, content: '' })),
  );
  await expect(readScriptFile(crowded, '剧本.docx')).rejects.toThrow('内容太多');
  const same = zip(Array.from({ length: 6000 }, () => ({ name: 'a.xml', content: '' })));
  await expect(readScriptFile(same, '剧本.docx')).rejects.toThrow('内容太多');
});

test('标签套得太深、属性太多的文件很快就被拒绝，不会卡住服务', async () => {
  const attributes = Array.from({ length: 200_000 }, (_, index) => `a${index}="1"`).join(' ');
  const started = performance.now();
  for (const body of ['<w:r>'.repeat(1_000_000), `<w:p ${attributes}/>`]) {
    const file = docxOf(documentXml(body));
    await expect(readScriptFile(file, '剧本.docx')).rejects.toThrow('不安全的内容');
  }
  expect(performance.now() - started).toBeLessThan(5000);
});

/** 几十 KB，层数和属性都没有超过上限，但是标签很多，每个都要逐层往上找命名空间。 */
const manyTags = (tag: string, count: number, depth = 90) =>
  docxOf(documentXml('<a>'.repeat(depth) + tag.repeat(count) + '</a>'.repeat(depth)));

test('层数和属性都没有超、但标签或属性很多的文件，也很快被拒绝', async () => {
  const started = performance.now();
  for (const file of [
    manyTags('<w:t/>', 3_000_000),
    manyTags(`<a ${Array.from({ length: 400 }, (_, index) => `a${index}=""`).join(' ')}/>`, 3500),
  ]) {
    expect(file.length).toBeLessThan(100 * 1024);
    await expect(readScriptFile(file, '剧本.docx')).rejects.toThrow('格式太多');
  }
  // 平常两三秒。有没有在上限处停下，看上面那句说明；这里只防算起来没有尽头，所以不卡得太紧。
  expect(performance.now() - started).toBeLessThan(60_000);
});

test('在单独的线程里读：结果一样，读的时候不挡住别的，超过时间就结束', async () => {
  const text = SAMPLE_SCRIPT.text;
  expect(await readUploadedScript(makeDocx(text), '剧本.docx')).toEqual(
    await readScriptFile(makeDocx(text), '剧本.docx'),
  );
  await expect(readUploadedScript(Buffer.from('雨。'), '剧本.pdf')).rejects.toThrow('只能导入');

  const slow = manyTags('<w:t/>', 900_000);
  const started = performance.now();
  let [longest, last] = [0, started];
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 10);
  await readUploadedScript(slow, '剧本.docx', { timeoutMs: 60_000 });
  clearInterval(timer);
  longest = Math.max(longest, performance.now() - last);
  // 挡住的话，从头到尾定时器一次也轮不到。和读了多久比，机器再慢也分得清。
  expect(longest).toBeLessThan((performance.now() - started) / 2);

  // 比名额多的排队，前面的被结束之后轮到后面的，一个都不会卡住。
  const stopped = Array.from({ length: 5 }, () =>
    readUploadedScript(slow, '剧本.docx', { timeoutMs: 50 }).catch((error) => error.message),
  );
  for (const message of await Promise.all(stopped)) expect(message).toContain('格式太复杂');
  expect((await readUploadedScript(makeDocx(text), '剧本.docx')).content).toBe(text);
});

test.each<[string, Buffer, string, string]>([
  ['旧的 .doc', Buffer.from('d0cf11e0a1b11ae1', 'hex'), '剧本.doc', '另存为 .docx'],
  ['加了密码的 docx', Buffer.from('d0cf11e0a1b11ae1', 'hex'), '剧本.docx', '加了密码'],
  ['扩展名是 txt 的压缩包', makeDocx('雨。'), '剧本.txt', '这是压缩文件'],
  ['内容不是 docx', Buffer.from('雨。'), '剧本.docx', '打不开'],
  ['只有一半的 docx', makeDocx('雨。').subarray(0, 200), '剧本.docx', '打不开'],
  ['普通的压缩包', zip([{ name: 'a.txt', content: '雨。' }]), '剧本.docx', '不是 Word 文档'],
  ['图片', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), '剧本.txt', '文字编码'],
  ['不支持的类型', Buffer.from('雨。'), '剧本.pdf', '只能导入'],
  ['没有扩展名', Buffer.from('雨。'), '剧本', '只能导入'],
])('打不开的文件说明原因：%s', async (_name, bytes, fileName, message) => {
  await expect(readScriptFile(bytes, fileName)).rejects.toThrow(message);
});

test('正在读的时候对方断开：马上停下，让出位置，不用等读完', async () => {
  const slow = docxOf(documentXml('<w:t/>'.repeat(900_000)));
  const leaving = new AbortController();
  // 正好占满同时读的个数。
  const reading = [1, 2].map(() =>
    readUploadedScript(slow, '剧本.docx', { timeoutMs: 60_000, signal: leaving.signal }),
  );
  const results = Promise.allSettled(reading);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const reason = new Error('断开了');
  leaving.abort(reason);
  expect(await results).toEqual([1, 2].map(() => ({ status: 'rejected', reason })));
  expect((await readUploadedScript(makeDocx('雨。'), '剧本.docx')).content).toBe('雨。');
});
