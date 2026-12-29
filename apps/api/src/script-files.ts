import { SCRIPT_FILE_MAX_BYTES, type ScriptFormat } from '@green-fruit/shared';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { type Entry, fromBufferPromise, type ZipFile } from 'yauzl';

/**
 * 读出剧本文件里的文字。文件来自外面，一律不可信：
 *
 * - 压缩包只读需要的两个文件，边解压边数大小，超过上限立即停止，不相信它自己写的大小。
 * - XML 里不允许 DOCTYPE，所以没有自定义实体，也不会去读外部的内容。
 * - 标签和属性太多、套得太深时停下。每个标签都要逐层往上找命名空间，所以时间约等于“标签数 × 层数”，
 *   几十 KB 的文件就能算几十秒。
 *
 * 上限只能挡住想到的写法，所以接口不直接调用这里，而是通过 script-file-thread.ts 在单独的线程里读。
 */
export class ScriptFileError extends Error {}

export interface ScriptFile {
  format: Exclude<ScriptFormat, 'paste'>;
  content: string;
  /** 文件里有、但没有导入的内容。 */
  notes: string[];
}

/** 解压之后的上限。几十万字的 document.xml 也只有几 MB。 */
const XML_MAX_BYTES = 20 * 1024 * 1024;
const ENTRIES_MAX = 5000;
/** Word 存出来的文件只有几十层，一个标签最多几十个属性。 */
const DEPTH_MAX = 100;
const ATTRIBUTES_MAX = 500;
/** 标签和属性一共最多多少。真实的文件里，每个平均有二十来个字节，会先碰到大小的上限。 */
const NODES_MAX = 1_000_000;

export async function readScriptFile(bytes: Buffer, fileName: string): Promise<ScriptFile> {
  if (bytes.length > SCRIPT_FILE_MAX_BYTES) throw new ScriptFileError('文件太大');
  const extension = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase() ?? '';
  if (extension === 'doc' || bytes.subarray(0, 4).equals(Buffer.from('d0cf11e0', 'hex'))) {
    throw new ScriptFileError('这是旧的 .doc 文件，或者加了密码。请在 Word 里另存为 .docx 再导入');
  }
  // 是不是 docx 看内容，不看扩展名。
  if (bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1'))) {
    if (extension !== 'docx') throw new ScriptFileError('这是压缩文件，不是文字文件');
    return { format: 'docx', ...(await readDocx(bytes)) };
  }
  if (extension === 'docx') throw new ScriptFileError('这个文件打不开，可能已经损坏');
  if (!['txt', 'md', 'markdown'].includes(extension)) {
    throw new ScriptFileError('只能导入 .docx、.txt 和 .md 文件');
  }
  return { format: extension === 'txt' ? 'txt' : 'md', content: decodeText(bytes), notes: [] };
}

// ---- 纯文字 ----

/** 认出编码。先看开头的标记，再试 UTF-8，都不是就在 GBK 和 Big5 里选更像的一个。 */
export function decodeText(bytes: Buffer): string {
  const [first, second, third] = bytes;
  if (first === 0xff && second === 0xfe) return requireText(decode(bytes, 'utf-16le'));
  if (first === 0xfe && second === 0xff) return requireText(decode(bytes, 'utf-16be'));
  const utf8 = decode(bytes, 'utf-8');
  if (utf8 !== null || (first === 0xef && second === 0xbb && third === 0xbf)) {
    return requireText(utf8);
  }
  // GB18030 包含 GBK。Big5 的文件常常也能按它解开，但全是乱码，看常用标点就能分清。
  const candidates = [decode(bytes, 'gb18030'), decode(bytes, 'big5')].filter(
    (text) => text !== null,
  );
  const marks = (text: string) => text.match(/[，。：！？、；「」“”]/g)?.length ?? 0;
  const [best = null] = candidates.sort((a, b) => marks(b) - marks(a));
  return requireText(best);
}

function decode(bytes: Buffer, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function requireText(text: string | null): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 文字文件里不该有控制字符
  if (text === null || /[\0-\x08\x0e-\x1a\x7f]/.test(text)) {
    throw new ScriptFileError('认不出这个文件的文字编码。请用 UTF-8 另存一次再导入');
  }
  return text;
}

// ---- docx ----

const OFFICE_DOCUMENT = /\/officeDocument$/;
const WORD_NAMESPACE = /\/wordprocessingml\/(?:2006\/)?main$/;
/** 里面的文字是重复的，或者已经删掉、移走的。 */
const SKIPPED = new Set(['Fallback', 'del', 'moveFrom', 'rt']);
const NOTES: Record<string, string> = {
  drawing: '图片',
  pict: '图片',
  object: '图片',
  footnoteReference: '脚注和尾注',
  endnoteReference: '脚注和尾注',
  commentReference: '批注',
  numPr: '自动编号',
  sym: '特殊符号',
};

async function readDocx(bytes: Buffer): Promise<Pick<ScriptFile, 'content' | 'notes'>> {
  try {
    const zip = await fromBufferPromise(bytes, { lazyEntries: true });
    const entries = new Map<string, Entry>();
    let count = 0;
    for await (const entry of zip.eachEntry()) {
      count += 1;
      if (count > ENTRIES_MAX) throw new ScriptFileError('这个文件里的内容太多，不能导入');
      entries.set(entry.fileName, entry);
    }
    const relations = await readEntry(zip, entries.get('_rels/.rels'));
    const path = relations === null ? null : findMainDocument(relations);
    const document = await readEntry(zip, entries.get(path ?? 'word/document.xml'));
    if (document === null) throw new ScriptFileError('这不是 Word 文档');
    return readDocument(document);
  } catch (error) {
    if (error instanceof ScriptFileError) throw error;
    throw new ScriptFileError('这个文件打不开，可能已经损坏，或者加了密码');
  }
}

async function readEntry(zip: ZipFile, entry: Entry | undefined): Promise<string | null> {
  if (!entry) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  const stream = await zip.openReadStreamPromise(entry);
  for await (const chunk of stream) {
    size += chunk.length;
    // 离开循环时会关掉流，不再解压。
    if (size > XML_MAX_BYTES) throw new ScriptFileError('这个文件解压之后太大，不能导入');
    chunks.push(chunk);
  }
  const content = Buffer.concat(chunks);
  const isUtf16 = content[0] === 0xff || content[0] === 0xfe;
  return isUtf16 ? decodeText(content) : new TextDecoder('utf-8', { fatal: true }).decode(content);
}

interface Handlers {
  open(tag: SaxesTagNS): void;
  text?(text: string): void;
  close?(tag: SaxesTagNS): void;
}

function parseXml(xml: string, { open, text = () => {}, close = () => {} }: Handlers) {
  const parser = new SaxesParser({ xmlns: true });
  const unsafe = () => new ScriptFileError('这个文件里有不安全的内容，不能导入');
  let depth = 0;
  let attributes = 0;
  let nodes = 0;
  const countNode = () => {
    nodes += 1;
    if (nodes > NODES_MAX) throw new ScriptFileError('这个文件里的格式太多，不能导入');
  };
  parser.on('error', (error) => {
    throw error;
  });
  parser.on('doctype', () => {
    throw unsafe();
  });
  parser.on('opentagstart', () => {
    countNode();
    depth += 1;
    attributes = 0;
    if (depth > DEPTH_MAX) throw unsafe();
  });
  parser.on('attribute', () => {
    countNode();
    attributes += 1;
    if (attributes > ATTRIBUTES_MAX) throw unsafe();
  });
  parser.on('opentag', open);
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', (tag) => {
    depth -= 1;
    close(tag);
  });
  parser.write(xml).close();
}

function findMainDocument(relations: string): string | null {
  let path: string | null = null;
  parseXml(relations, {
    open({ attributes }) {
      if (!OFFICE_DOCUMENT.test(attributes.Type?.value ?? '')) return;
      path ??= attributes.Target?.value.replace(/^\//, '') ?? null;
    },
  });
  return path;
}

/** 一个 Word 段落是一行，手动换行也另起一行。 */
function readDocument(xml: string): Pick<ScriptFile, 'content' | 'notes'> {
  const lines: string[] = [];
  const notes = new Set<string>();
  /** 文本框里的段落套在外面的段落里。 */
  const paragraphs: string[] = [];
  let skipping = 0;
  let isText = false;
  const append = (text: string) => {
    if (paragraphs.length > 0) paragraphs[paragraphs.length - 1] += text;
  };
  parseXml(xml, {
    open({ local, uri }) {
      if (skipping > 0 || SKIPPED.has(local)) {
        skipping += 1;
        return;
      }
      if (!WORD_NAMESPACE.test(uri)) return;
      const note = NOTES[local];
      if (note) notes.add(note);
      if (local === 'p') paragraphs.push('');
      if (local === 't') isText = true;
      if (local === 'tab') append('\t');
      if (local === 'br' || local === 'cr') append('\n');
      if (local === 'noBreakHyphen') append('-');
    },
    text(text) {
      if (isText && skipping === 0) append(text);
    },
    close({ local, uri }) {
      if (skipping > 0) {
        skipping -= 1;
        return;
      }
      if (!WORD_NAMESPACE.test(uri)) return;
      if (local === 't') isText = false;
      if (local === 'p') lines.push(paragraphs.pop() ?? '');
    },
  });
  return { content: lines.join('\n'), notes: [...notes] };
}
