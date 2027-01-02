import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { packZip } from '../../../test/support/music-machine.ts';
import { openZip } from '../../../test/support/zip.ts';
import { BadZipError, readZip, writeZip } from '../src/index.ts';

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-zip-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));
const { signal } = new AbortController();
const options = { at: new Date(2026, 11, 30, 9, 5, 7), signal };

test('别的程序打得开，中文名字和内容都对，空的和分几次读的大文件也一样', async () => {
  const big = Buffer.alloc(300_000, '一二三');
  await writeFile(join(directory, 'big'), big);
  await writeFile(join(directory, 'empty'), '');
  const output = join(directory, 'out.zip');
  await writeZip(
    output,
    [
      { name: '说明.txt', from: { text: '你来了。\r\n' } },
      { name: '镜头/01 镜头3.mp4', from: { path: join(directory, 'big') } },
      { name: '空的', from: { path: join(directory, 'empty') } },
    ],
    options,
  );
  const files = await openZip(await readFile(output));
  expect([...files.keys()]).toEqual(['说明.txt', '镜头/01 镜头3.mp4', '空的']);
  expect(files.get('说明.txt')?.toString()).toBe('你来了。\r\n');
  expect(files.get('镜头/01 镜头3.mp4')?.equals(big)).toBe(true);
  expect(files.get('空的')).toHaveLength(0);
  // 大小和校验值写在文件头里：从头往后读的解压（手机、Java）只认这种。
  const header = await readFile(output);
  let position = 0;
  for (const [name, content] of files) {
    expect(header.readUInt32LE(position), name).toBe(0x04034b50);
    expect(header.readUInt16LE(position + 6) & 0x08).toBe(0);
    expect(header.readUInt32LE(position + 14)).toBe(crc32(content));
    expect(header.readUInt32LE(position + 18)).toBe(content.length);
    expect(header.readUInt32LE(position + 22)).toBe(content.length);
    position += 30 + header.readUInt16LE(position + 26) + content.length;
  }
  // 写成 Unix 上做的，不然 Linux 的 unzip 解出来的中文名字是乱码。
  const bytes = await readFile(output);
  expect(bytes[bytes.indexOf('PK\u0001\u0002') + 5]).toBe(3);
});

test('会跑到别的目录去的名字、重名的，都不写；取消了就停下', async () => {
  const from = { text: '一' };
  const write = (names: string[], signalled = signal) =>
    writeZip(
      join(directory, 'bad.zip'),
      names.map((name) => ({ name, from })),
      { ...options, signal: signalled },
    );
  for (const name of ['../a', '/a', 'a/../b', 'a//b', './a', '']) {
    await expect(write([name]), name).rejects.toThrow('不能有这个名字');
  }
  await expect(write(['a', 'a'])).rejects.toThrow('重名');
  await expect(write(['a'], AbortSignal.abort(new Error('取消了')))).rejects.toThrow('取消了');
});

test('读：只要写明的几个名字，别的不看；自己写的和没有压缩的都读得出', async () => {
  const output = join(directory, 'read.zip');
  await writeZip(output, [{ name: '歌词.json', from: { text: '{"一":1}' } }], options);
  const own = readZip(await readFile(output), { '歌词.json': 100, 没有的: 100 });
  expect(own).toEqual({ '歌词.json': Buffer.from('{"一":1}') });
  const zip = packZip({ 'song.flac': 'fLaC', '../../etc/passwd': 'x', 'a.txt': 'a' });
  expect(readZip(zip, { 'song.flac': 4 })).toEqual({ 'song.flac': Buffer.from('fLaC') });
  // 别人写的程序也打得开测试里用的这种。
  expect((await openZip(packZip({ 'a.txt': 'a', 'b.txt': 'b' }))).size).toBe(2);
});

test('读：太大的、损坏的、写的和实际对不上的、重名的、不是 zip 的，都不收，也不会一直解压', () => {
  const zip = packZip({ 'a.txt': 'hello' });
  const broken = (change: (bytes: Buffer) => void) => {
    const copy = Buffer.from(zip);
    change(copy);
    return copy;
  };
  const entry = zip.indexOf(Buffer.from('PK\x01\x02', 'latin1'));
  const bomb = deflateRawSync(Buffer.alloc(5_000_000));
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from('not a zip at all, really'),
    zip.subarray(0, zip.length - 30),
    // 内容改了一个字，校验值对不上。
    broken((copy) => copy.write('j', copy.indexOf('hello'))),
    // 大小写小了。
    broken((copy) => copy.writeUInt32LE(3, entry + 24)),
    // 位置指到外面。
    broken((copy) => copy.writeUInt32LE(0xfffffff0, entry + 42)),
    // 加了密。
    broken((copy) => copy.writeUInt16LE(1, entry + 8)),
    Buffer.concat([zip.subarray(0, entry), twice(zip, entry)]),
  ]) {
    expect(() => readZip(bytes, { 'a.txt': 100 })).toThrow(BadZipError);
  }
  expect(() => readZip(zip, { 'a.txt': 4 })).toThrow('a.txt 太大');
  // 写着只有 5 字节，解开有几 MB。
  const packed = packZip({ 'a.txt': bomb });
  const at = packed.indexOf(Buffer.from('PK\x01\x02', 'latin1'));
  packed.writeUInt16LE(8, at + 10);
  packed.writeUInt32LE(5, at + 24);
  expect(() => readZip(packed, { 'a.txt': 100 })).toThrow(BadZipError);
});

/** 目录里同一个名字写两遍。 */
function twice(zip: Buffer, entry: number): Buffer {
  const end = zip.indexOf(Buffer.from('PK\x05\x06', 'latin1'));
  const own = zip.subarray(entry, end);
  const tail = Buffer.from(zip.subarray(end));
  tail.writeUInt16LE(2, 8);
  tail.writeUInt16LE(2, 10);
  return Buffer.concat([own, own, tail]);
}
