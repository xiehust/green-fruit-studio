import { createReadStream } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { ZIP_MAX_BYTES } from '@green-fruit/shared';

/*
 * 写 zip。视频和声音已经压过，再压也小不了多少，所以原样放进去，几乎不花时间。只写最普通的格式，各个系统双击都能
 * 打开；它放不下 4 GB 以上的内容。
 */

export interface ZipFile {
  /** 用 / 隔开目录。 */
  name: string;
  /** 从哪个文件来，或者直接写内容。 */
  from: { path: string } | { text: string };
}

/** 内容太多，普通的 zip 放不下。 */
export class ZipTooLargeError extends Error {
  constructor() {
    super('内容超过 4 GB，放不进一个 zip');
    this.name = 'ZipTooLargeError';
  }
}
const MAX_BYTES = ZIP_MAX_BYTES;
const MAX_FILES = 0xffff;

/** 名字是 UTF-8。 */
const FLAGS = 0x0800;
/** 2.0 版的读得了。 */
const VERSION = 20;
/** 写成 Unix 上做的。不然 Linux 的 unzip 不管名字是不是 UTF-8，解出来的中文是乱码。 */
const MADE_ON_UNIX = 3 << 8;
/** 普通的文件，自己能改，别人能读。 */
const FILE_MODE = (0o100644 << 16) >>> 0;

export async function writeZip(
  output: string,
  files: readonly ZipFile[],
  {
    at,
    signal,
    onBytes,
  }: {
    /** 里面的文件都写成这个时间。 */
    at: Date;
    signal: AbortSignal;
    /** 又写了多少。 */
    onBytes?: (bytes: number) => void;
  },
): Promise<void> {
  if (files.length > MAX_FILES) throw new ZipTooLargeError();
  // 写到别的目录去的、重名的，都是程序写错了。
  const names = new Set(files.map(({ name }) => name));
  if (names.size !== files.length) throw new Error('zip 里有重名的文件');
  const unsafe = files.find(({ name }) =>
    name.split('/').some((part) => part === '' || part === '.' || part === '..'),
  );
  if (unsafe) throw new Error(`zip 里不能有这个名字：${unsafe.name}`);

  const file = await open(output, 'w');
  try {
    let position = 0;
    const write = async (bytes: Uint8Array) => {
      if (position + bytes.byteLength > MAX_BYTES) throw new ZipTooLargeError();
      await writeAll(file, bytes, position);
      position += bytes.byteLength;
    };
    const stamp = dosTime(at);
    const entries: Buffer[] = [];
    for (const { name, from } of files) {
      const start = position;
      const encoded = Buffer.from(name, 'utf8');
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(VERSION, 4);
      header.writeUInt16LE(FLAGS, 6);
      header.writeUInt32LE(stamp, 10);
      header.writeUInt16LE(encoded.length, 26);
      await write(Buffer.concat([header, encoded]));

      let [size, check] = [0, 0];
      const content = 'path' in from ? createReadStream(from.path) : [Buffer.from(from.text)];
      for await (const chunk of content as AsyncIterable<Buffer> | Iterable<Buffer>) {
        signal.throwIfAborted();
        check = crc32(chunk, check);
        size += chunk.byteLength;
        await write(chunk);
        onBytes?.(chunk.byteLength);
      }
      // 写完才知道有多大，回头补在文件头里。写在内容后面也合规矩，但手机和 Java 的解压不认。
      const sizes = Buffer.alloc(12);
      sizes.writeUInt32LE(check, 0);
      sizes.writeUInt32LE(size, 4);
      sizes.writeUInt32LE(size, 8);
      await writeAll(file, sizes, start + 14);

      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(MADE_ON_UNIX | VERSION, 4);
      entry.writeUInt16LE(VERSION, 6);
      entry.writeUInt16LE(FLAGS, 8);
      entry.writeUInt32LE(stamp, 12);
      sizes.copy(entry, 16);
      entry.writeUInt16LE(encoded.length, 28);
      entry.writeUInt32LE(FILE_MODE, 38);
      entry.writeUInt32LE(start, 42);
      entries.push(entry, encoded);
    }
    const directory = Buffer.concat(entries);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(position, 16);
    await write(Buffer.concat([directory, end]));
  } finally {
    await file.close();
  }
}

async function writeAll(file: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  let done = 0;
  while (done < bytes.byteLength) {
    done += (await file.write(bytes, done, bytes.byteLength - done, position + done)).bytesWritten;
  }
}

/** 前 16 位是时间，后 16 位是日期，精确到 2 秒，用电脑自己的时区。 */
function dosTime(at: Date): number {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  return ((date << 16) | time) >>> 0;
}
