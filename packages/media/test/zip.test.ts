import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { openZip } from '../../../test/support/zip.ts';
import { writeZip } from '../src/index.ts';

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
