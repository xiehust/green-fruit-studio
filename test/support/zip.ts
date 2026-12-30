import { crc32 } from 'node:zlib';
import { type Entry, fromBufferPromise } from 'yauzl';

/** 用别人写的程序打开 zip，每个文件的大小和校验值也对一遍。 */
export async function openZip(bytes: Buffer): Promise<Map<string, Buffer>> {
  const zip = await fromBufferPromise(bytes);
  const files = new Map<string, Buffer>();
  for await (const entry of zip.eachEntry() as AsyncIterable<Entry>) {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
    const content = Buffer.concat(chunks);
    if (crc32(content) !== entry.crc32) throw new Error(`${entry.fileName} 的校验值不对`);
    files.set(entry.fileName, content);
  }
  return files;
}
