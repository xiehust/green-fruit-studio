import { crc32, deflateRawSync } from 'node:zlib';

/** 打包成 zip。claimedSize 用来写一个假的解压后大小。 */
export function zip(files: { name: string; content: string | Buffer; claimedSize?: number }[]) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, content, claimedSize } of files) {
    const bytes = Buffer.from(content);
    const data = deflateRawSync(bytes);
    const path = Buffer.from(name);
    const header = (signature: number, extra: number) => {
      const buffer = Buffer.alloc(extra);
      buffer.writeUInt32LE(signature);
      return buffer;
    };
    const describe = (buffer: Buffer, at: number) => {
      buffer.writeUInt16LE(20, at);
      buffer.writeUInt16LE(0x0800, at + 2);
      buffer.writeUInt16LE(8, at + 4);
      buffer.writeUInt32LE(crc32(bytes), at + 10);
      buffer.writeUInt32LE(data.length, at + 14);
      buffer.writeUInt32LE(claimedSize ?? bytes.length, at + 18);
      buffer.writeUInt16LE(path.length, at + 22);
    };
    const local = header(0x04034b50, 30);
    describe(local, 4);
    const central = header(0x02014b50, 46);
    describe(central, 6);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, data);
    directory.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const RELATIONS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const documentXml = (body: string, doctype = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>${doctype}
<w:document xmlns:w="${WORD}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${body}</w:body></w:document>`;

export const docxOf = (documentContent: string) =>
  zip([
    { name: '[Content_Types].xml', content: '<Types/>' },
    { name: '_rels/.rels', content: RELATIONS },
    { name: 'word/document.xml', content: documentContent },
  ]);

/** 每行一个段落。每段拆成两截，和 Word 存出来的一样。 */
export const makeDocx = (text: string) =>
  docxOf(
    documentXml(
      text
        .split('\n')
        .map((line) => {
          const middle = Math.floor([...line].length / 2);
          const halves = [[...line].slice(0, middle), [...line].slice(middle)];
          const runs = halves.map(
            (half) => `<w:r><w:t xml:space="preserve">${escapeXml(half.join(''))}</w:t></w:r>`,
          );
          return `<w:p>${runs.join('')}</w:p>`;
        })
        .join(''),
    ),
  );
