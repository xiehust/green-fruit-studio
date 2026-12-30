/** 一份文字文件解开之后的样子。 */
export interface DecodedText {
  text: string;
  encoding: 'UTF-8' | 'UTF-16' | 'GB18030' | 'Big5';
  /** 有几个字解不开，或者是不该有的控制字符。解不开的写成“�”，控制字符去掉。 */
  damaged: number;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: 文字文件里不该有控制字符
const CONTROLS = /[\0-\x08\x0e-\x1a\x7f]/g;
const MARKS = /[，。：！？、；「」“”]/g;
/** 看常用标点够不够多，看开头这么多字就够了。 */
const SAMPLE_LENGTH = 200_000;

/**
 * 认出编码。先看开头的标记，再试 UTF-8，都不是就在 GB18030（包含 GBK）和 Big5 里选更像的一个：Big5 的文件常常也能按
 * GB18030 解开，但全是乱码，看常用标点就能分清。
 *
 * tolerance：最多有多大比例的字解不开还接受，0 就是一个都不行。认不出、或者不是文字时返回 null。
 */
export function decodeText(bytes: Uint8Array, tolerance = 0): DecodedText | null {
  const [first, second, third] = bytes;
  if (first === 0xff && second === 0xfe) return read(bytes, 'utf-16le', 'UTF-16', tolerance);
  if (first === 0xfe && second === 0xff) return read(bytes, 'utf-16be', 'UTF-16', tolerance);
  const utf8 = read(bytes, 'utf-8', 'UTF-8', 0);
  if (utf8) return utf8;
  if (first === 0xef && second === 0xbb && third === 0xbf) {
    return read(bytes, 'utf-8', 'UTF-8', tolerance);
  }
  for (const allowed of tolerance > 0 ? [0, tolerance] : [0]) {
    const candidates = [
      ...(allowed > 0 ? [read(bytes, 'utf-8', 'UTF-8', allowed)] : []),
      read(bytes, 'gb18030', 'GB18030', allowed),
      read(bytes, 'big5', 'Big5', allowed),
    ].filter((one) => one !== null);
    const [best] = candidates.sort((a, b) => marksIn(b.text) - marksIn(a.text));
    if (best) return best;
  }
  return null;
}

const marksIn = (text: string) => text.slice(0, SAMPLE_LENGTH).match(MARKS)?.length ?? 0;

function read(
  bytes: Uint8Array,
  label: string,
  encoding: DecodedText['encoding'],
  tolerance: number,
): DecodedText | null {
  let text: string;
  try {
    text = new TextDecoder(label, { fatal: tolerance === 0 }).decode(bytes);
  } catch {
    return null;
  }
  const controls = text.match(CONTROLS)?.length ?? 0;
  const damaged = tolerance === 0 ? controls : controls + (text.match(/\ufffd/g)?.length ?? 0);
  if (damaged > text.length * tolerance) return null;
  return { text: controls > 0 ? text.replace(CONTROLS, '') : text, encoding, damaged };
}
