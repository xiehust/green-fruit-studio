import { mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiskMediaStore, StorageFullError } from '@green-fruit/media';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

// 其余都用真实的磁盘，只在需要时让新建文件失败。
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, open: vi.fn(original.open) };
});

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
});
afterEach(() => rm(directory, { recursive: true }));

test('磁盘的文件数量用完、新建不了文件时，也说明是存储空间不够', async () => {
  const media = await createDiskMediaStore(directory);
  vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
  await expect(media.write(crypto.randomUUID(), Buffer.from('图'))).rejects.toThrow(
    StorageFullError,
  );
  expect(await readdir(directory)).toEqual([]);
});

test('编号已经用过时报错，原来的文件不变', async () => {
  const media = await createDiskMediaStore(directory);
  const id = crypto.randomUUID();
  await media.write(id, Buffer.from('原来的'));
  await expect(media.write(id, Buffer.from('后来的'))).rejects.toMatchObject({ code: 'EEXIST' });
  const chunks = await (await media.read(id))?.toArray();
  expect(Buffer.concat(chunks ?? []).toString()).toBe('原来的');
});
