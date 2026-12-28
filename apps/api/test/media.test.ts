import { type FileHandle, open, readdir, symlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { transitions } from '@green-fruit/jobs';
import { IMAGE_LIMITS } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  makeAnimatedPng,
  makeImage,
  makePngBomb,
  makePngWithText,
} from '../../../test/support/images.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { expectRecordsHaveFiles, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let location: Awaited<ReturnType<typeof me.newLocation>>;

async function start(options: Parameters<typeof startStudio>[0] = {}) {
  studio = await startStudio(options);
  me = settingsClient(await studio.signedIn('member', 'member'));
  location = await me.newLocation((await me.newWork()).id);
}
beforeEach(() => start());
afterEach(() => studio.stop());

test.each(['png', 'jpeg', 'webp'] as const)('上传 %s 后，读到的内容和原图一致', async (format) => {
  const bytes = await makeImage({ format });
  const { images } = await me.upload(location, 'wide', { bytes });
  const response = await me.send('GET', `/api/media/${images[0]?.id}`);
  expect(response.statusCode).toBe(200);
  expect(response.rawPayload.equals(bytes)).toBe(true);
  expect(response.headers).toMatchObject({
    'content-type': `image/${format}`,
    'x-content-type-options': 'nosniff',
    'content-disposition': 'inline',
    'cache-control': 'no-store',
    'cross-origin-resource-policy': 'same-origin',
  });
  const policy = String(response.headers['content-security-policy']);
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain('sandbox');
});

test('未登录、会话已退出时不能读取媒体文件，也不能上传', async () => {
  const { images } = await me.upload(location, 'wide');
  const url = `/api/media/${images[0]?.id}`;
  const stranger = studio.browser();
  const upload = `/api/locations/${location.id}/images?requestId=${crypto.randomUUID()}&purpose=other`;
  for (const response of [
    await stranger.send('GET', url),
    await stranger.send('POST', upload, {
      body: await makeImage(),
      headers: { 'content-type': 'application/octet-stream' },
    }),
  ]) {
    expect([response.statusCode, response.json().error]).toEqual([401, 'not_signed_in']);
  }

  const cookies = Object.fromEntries(me.cookies);
  await me.send('DELETE', '/api/session');
  expect((await studio.app.inject({ url, cookies })).statusCode).toBe(401);
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 1, files: 1 });
});

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><script/></svg>';
const pngStart = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test.each([
  ['空文件', () => Buffer.alloc(0)],
  ['网页', () => Buffer.from('<!doctype html><script>alert(1)</script>')],
  ['SVG', () => Buffer.from(svg)],
  ['带 XML 声明的 SVG', () => Buffer.from(`<?xml version="1.0"?>\n${svg}`)],
  ['开头像 PNG 的网页', () => Buffer.concat([pngStart, Buffer.from('<script>alert(1)</script>')])],
  ['GIF', () => makeImage({ format: 'gif' })],
  ['TIFF', () => makeImage({ format: 'tiff' })],
  ['AVIF', () => makeImage({ format: 'avif' })],
  ['PDF', () => Buffer.from('%PDF-1.7\n')],
  ['传了一半的 PNG', async () => (await makeNoise('png')).subarray(0, 20_000)],
  ['传了一半的 JPEG', async () => (await makeNoise('jpeg')).subarray(0, 20_000)],
  ['动态 WebP', makeAnimatedWebp],
  ['动态 PNG', makeAnimatedPng],
])('拒绝不能用的文件：%s', async (_name, make) => {
  const response = await me.tryUpload(location, 'wide', { bytes: await make() });
  expect([response.statusCode, response.json().error]).toEqual([400, 'unsuitable_image']);
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 0, files: 0 });
});

test('动图说明是动图；静态 PNG 里碰巧有同样的字样时可以用', async () => {
  for (const bytes of [await makeAnimatedWebp(), await makeAnimatedPng()]) {
    const response = await me.tryUpload(location, 'wide', { bytes });
    expect(response.json().message).toContain('不能使用动图');
  }
  await me.upload(location, 'wide', { bytes: await makePngWithText('acTL') });
});

test('服务进程里关掉了其他格式的解码器，SVG 不会被解析', async () => {
  await expect(sharp(Buffer.from(svg)).metadata()).rejects.toThrow('unsupported image format');
});

const makeNoise = (format: 'png' | 'jpeg') =>
  sharp({
    create: {
      width: 600,
      height: 600,
      channels: 3,
      background: '#888',
      noise: { type: 'gaussian', mean: 128, sigma: 40 },
    },
  })
    .toFormat(format)
    .toBuffer();

async function makeAnimatedWebp() {
  const frames = await Promise.all(['#f00', '#0f0'].map((color) => makeImage({ color })));
  return sharp(frames, { join: { animated: true } })
    .webp()
    .toBuffer();
}

test.each([
  ['太小', 239, 800, '至少要 240 像素'],
  ['边长太大', 8001, 300, '不能超过 8000 像素'],
  ['太窄长', 3000, 300, '8 倍'],
  ['总像素太多', 5100, 5000, '2500 万像素'],
])('拒绝尺寸不合适的图，并说明要求：%s', async (_name, width, height, reason) => {
  const bytes = await makeImage({ width, height });
  const response = await me.tryUpload(location, 'wide', { bytes });
  expect([response.statusCode, response.json().error]).toEqual([400, 'unsuitable_image']);
  expect(response.json().message).toContain(`${width}×${height}`);
  expect(response.json().message).toContain(reason);
});

test('刚好在尺寸边界上的图可以用', async () => {
  for (const [width, height] of [
    [240, 1920],
    [8000, 3125],
  ]) {
    await me.upload(location, 'other', { bytes: await makeImage({ width, height } as object) });
  }
});

test('很小的文件解压后有几亿像素，不解码就拒绝', async () => {
  const bytes = makePngBomb(30_000, 30_000);
  expect(bytes.length).toBeLessThan(1_000_000);
  const before = process.memoryUsage().rss;
  const response = await me.tryUpload(location, 'wide', { bytes });
  expect(response.json()).toMatchObject({ error: 'unsuitable_image' });
  expect(response.json().message).toContain('30000×30000');
  expect(process.memoryUsage().rss - before).toBeLessThan(100_000_000);
});

test('超过文件大小上限时拒绝，上限以内的大文件可以上传', async () => {
  const image = await makeImage({ format: 'jpeg' });
  // JPEG 结尾之后的内容会被忽略，用来凑出想要的大小。
  const padded = (size: number) => Buffer.concat([image, Buffer.alloc(size - image.length)]);
  const response = await me.tryUpload(location, 'wide', {
    bytes: padded(IMAGE_LIMITS.maxBytes + 1),
  });
  expect([response.statusCode, response.json().error]).toEqual([413, 'file_too_large']);
  await me.upload(location, 'wide', { bytes: padded(IMAGE_LIMITS.maxBytes) });
});

test('手机照片按转正后的尺寸记录', async () => {
  const bytes = await sharp(await makeImage({ width: 800, height: 600 }))
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const { images } = await me.upload(location, 'wide', { bytes });
  expect(images[0]).toMatchObject({ width: 600, height: 800 });
});

test('存储名由系统生成；地址里不能带路径', async () => {
  const { images } = await me.upload(location, 'wide');
  expect(await readdir(studio.mediaDirectory)).toEqual([images[0]?.id]);
  for (const id of ['..%2F..%2Fpackage.json', '%2Fetc%2Fpasswd', 'a.png']) {
    expect((await me.send('GET', `/api/media/${id}`)).statusCode).toBe(400);
  }
  expect((await me.send('GET', `/api/media/${crypto.randomUUID()}`)).statusCode).toBe(404);
  await expect(studio.media.read('../package.json')).rejects.toThrow('uuid');
});

/** 之后每次写文件都只写进去一部分，然后像真的磁盘那样报错。返回的函数让它恢复正常。 */
async function breakDisk(code: string) {
  const file = await open(import.meta.filename);
  const prototype: FileHandle = Object.getPrototypeOf(file);
  await file.close();
  const spy = vi.spyOn(prototype, 'writeFile').mockImplementation(async function (
    this: FileHandle,
    bytes,
  ) {
    await this.write((bytes as Buffer).subarray(0, 100));
    throw Object.assign(new Error(code), { code });
  });
  return () => spy.mockRestore();
}

test('磁盘写满时说明原因，不留残片也没有记录，原来的图还在，腾出空间后可以重试', async () => {
  const before = await me.upload(location, 'wide');
  const replaces = before.images[0]?.id;
  const requestId = crypto.randomUUID();
  const repair = await breakDisk('ENOSPC');
  const failed = await me.tryUpload(location, 'wide', { replaces, requestId });
  repair();
  // 界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
  expect([failed.statusCode, failed.json().error]).toEqual([413, 'storage_full']);
  expect(failed.json().message).toContain('服务器的存储空间不够');
  expect(studio.logs.join('')).toContain('存储空间不够');
  expect(await me.read(location)).toEqual(before);
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 1, files: 1 });

  const after = await me.upload(location, 'wide', { replaces, requestId });
  expect(after.images[0]?.id).not.toBe(replaces);
  await expectRecordsHaveFiles(studio);
});

test('写文件遇到其他错误时，同样不留残片和记录', async () => {
  const repair = await breakDisk('EIO');
  const failed = await me.tryUpload(location, 'wide');
  repair();
  expect(failed.statusCode).toBe(500);
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 0, files: 0 });
});

test('写好文件后数据库断开，没有记录也没有换图，孤立文件之后能清理掉', async () => {
  await studio.stop();
  let disconnect = false;
  await start({
    wrapMedia: (media) => ({
      ...media,
      write: async (id, bytes) => {
        await media.write(id, bytes);
        if (disconnect) await studio.setDatabaseAvailable(false);
      },
    }),
  });
  const before = await me.upload(location, 'wide');
  disconnect = true;
  const failed = await me.tryUpload(location, 'wide', { replaces: before.images[0]?.id });
  expect(failed.statusCode).toBe(500);
  await studio.setDatabaseAvailable(true);
  expect(await me.read(location)).toEqual(before);
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 1, files: 2 });

  await makeOld();
  await cleanMedia(studio.db, studio.media, { remove: true });
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 1, files: 1 });
});

/** 让现有的文件看起来是两天前写的。记录的时间由 cleanMedia 的 now 参数控制。 */
async function makeOld() {
  const time = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (const name of await readdir(studio.mediaDirectory)) {
    await utimes(join(studio.mediaDirectory, name), time, time);
  }
}

test('清理时保留正在用的图、历史定稿里的图和一天以内的文件', async () => {
  const first = await me.approve(await me.upload(location, 'wide'));
  const unused = await me.upload(location, 'wide', { replaces: first.images[0]?.id });
  const current = await me.upload(location, 'wide', { replaces: unused.images[0]?.id });
  await studio.media.write(crypto.randomUUID(), Buffer.from('上传中断留下的'));
  const later = { now: new Date(Date.now() + 25 * 60 * 60 * 1000) };

  expect(await cleanMedia(studio.db, studio.media, { remove: true })).toEqual({
    unused: 0,
    withoutRecord: 0,
  });
  expect(await cleanMedia(studio.db, studio.media, { remove: false, ...later })).toEqual({
    unused: 1,
    withoutRecord: 1,
  });
  expect(await expectRecordsHaveFiles(studio)).toEqual({ records: 3, files: 4 });

  expect(await cleanMedia(studio.db, studio.media, { remove: true, ...later })).toEqual({
    unused: 1,
    withoutRecord: 1,
  });
  expect((await readdir(studio.mediaDirectory)).sort()).toEqual(
    [first.images[0]?.id, current.images[0]?.id].sort(),
  );
  expect(await me.read(location)).toEqual(current);
});

test('清理到任何一步时，人确认留下的结果能用：刚完成的文件都不会删', async () => {
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  const { db, media } = studio;
  const later = { now: new Date(Date.now() + 25 * 60 * 60 * 1000) };
  let step = 0;
  let reached = true;
  while (reached) {
    // 一句配音，收到了但没有通过检查，文件留着。
    const { shot } = await me.newReadyShot({ texts: ['好。'] });
    const [job] = (await me.speak(shot.id)).jobs;
    const id = job?.id ?? '';
    const mediaId = crypto.randomUUID();
    const bytes = Buffer.from('假的声音');
    const info = { contentType: 'audio/wav', durationMs: 800, width: null, height: null } as const;
    const sent = { id, status: 'downloading', provider_job_id: null } as const;
    await media.write(mediaId, bytes);
    await transitions.startSubmitting(db, id);
    await transitions.receiveResult(db, id, bytes, 1);
    await transitions.keepRejected(db, sent, {
      mediaId,
      info: { ...info, byteSize: bytes.length, intact: true },
      problem: '时长不对',
    });
    await transitions.failDownload(db, sent, '时长不对');

    // 清理每做完一次查询就停一下，在第 step 次之后确认。
    let queries = 0;
    const paused = db.withPlugin({
      transformQuery: ({ node }) => node,
      transformResult: async ({ result }) => {
        if (queries === step) {
          expect(await transitions.acceptReceived(db, id, mediaId, me.account.id)).toBe(true);
        }
        queries += 1;
        return result;
      },
    });
    await cleanMedia(paused, media, { remove: true, ...later });
    reached = queries > step;
    step += 1;
    if (reached) expect((await me.readJob(id)).result?.mediaId).toBe(mediaId);
    expect([step, await readdir(studio.mediaDirectory)]).toEqual([
      step,
      expect.arrayContaining([mediaId]),
    ]);
  }
  // 每一步都试过。
  expect(step).toBeGreaterThan(2);
});

test('列出文件之后，其中一个刚好被后台删掉：清理照常做完', async () => {
  const [gone, left] = [crypto.randomUUID(), crypto.randomUUID()].sort() as [string, string];
  await studio.media.write(left, Buffer.from('没有记录的'));
  // 指向不存在的文件：目录里列得出来，读它的时间时已经没有了。
  await symlink('/nonexistent', join(studio.mediaDirectory, gone));
  const later = { now: new Date(Date.now() + 25 * 60 * 60 * 1000) };
  expect(await cleanMedia(studio.db, studio.media, { remove: true, ...later })).toEqual({
    unused: 0,
    withoutRecord: 1,
  });
  expect(await readdir(studio.mediaDirectory)).toEqual([gone]);
});

test('列出没有记录的文件之后，才有记录引用它：删之前再核对一次，不删', async () => {
  const { db, media } = studio;
  const id = crypto.randomUUID();
  const bytes = await makeImage();
  await media.write(id, bytes);
  let added = false;
  const slow = db.withPlugin({
    transformQuery: ({ node }) => node,
    transformResult: async ({ result }) => {
      if (!added && result.rows.some((row) => row.id === id)) {
        added = true;
        await db
          .insertInto('media_files')
          .values({
            id,
            request_id: crypto.randomUUID(),
            work_id: location.work.id,
            content_type: 'image/png',
            byte_size: bytes.length,
            width: 8,
            height: 8,
          })
          .execute();
      }
      return result;
    },
  });
  const now = new Date(Date.now() + 25 * 60 * 60 * 1000);
  expect(await cleanMedia(slow, media, { remove: true, now })).toMatchObject({ withoutRecord: 0 });
  expect(added).toBe(true);
  expect(await readdir(studio.mediaDirectory)).toEqual([id]);
});

test('可以只读取一段；范围不合适时按标准处理', async () => {
  const bytes = await makeImage();
  const { images } = await me.upload(location, 'wide', { bytes });
  const read = (range: string) =>
    me.send('GET', `/api/media/${images[0]?.id}`, { headers: { range } });
  const size = bytes.length;
  for (const [range, start, end] of [
    ['bytes=0-9', 0, 9],
    ['bytes=10-', 10, size - 1],
    ['bytes=-5', size - 5, size - 1],
    [`bytes=${size - 1}-${size + 100}`, size - 1, size - 1],
  ] as const) {
    const response = await read(range);
    expect([range, response.statusCode]).toEqual([range, 206]);
    expect(response.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`);
    expect(response.headers['content-length']).toBe(String(end - start + 1));
    expect(response.rawPayload.equals(bytes.subarray(start, end + 1))).toBe(true);
  }
  for (const range of [`bytes=${size}-`, 'bytes=-0']) {
    const response = await read(range);
    expect([range, response.statusCode]).toEqual([range, 416]);
    expect(response.headers['content-range']).toBe(`bytes */${size}`);
  }
  // 不认识的写法、多段和写反的，都返回整个文件。
  for (const range of ['items=0-1', 'bytes=0-1,4-5', 'bytes=9-3', 'bytes=-']) {
    const response = await read(range);
    expect([range, response.statusCode, response.rawPayload.length]).toEqual([range, 200, size]);
  }
  const whole = await me.send('GET', `/api/media/${images[0]?.id}`);
  expect([whole.statusCode, whole.headers['accept-ranges']]).toEqual([200, 'bytes']);
  const stranger = await studio.browser().send('GET', `/api/media/${images[0]?.id}`, {
    headers: { range: 'bytes=0-9' },
  });
  expect(stranger.statusCode).toBe(401);
});
