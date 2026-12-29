import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createThumbnails, runFfmpeg } from '@green-fruit/media';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('member', 'member'));
});
afterEach(() => studio.stop());

const saved = () => readdir(join(studio.mediaDirectory, '.thumbnails')).catch(() => []);
const read = (id: string, width: number | string = 320, headers = {}) =>
  me.send('GET', `/api/media/${id}/thumbnail?width=${width}`, { headers });

async function addImage(bytes: Buffer) {
  const location = await me.newLocation((await me.newWork()).id);
  const { images } = await me.upload(location, 'wide', { bytes });
  return images[0]?.id ?? '';
}

/** 直接写入一个媒体文件和它的记录。 */
async function addMedia(bytes: Buffer, contentType: 'video/mp4' | 'audio/wav') {
  const id = crypto.randomUUID();
  await studio.media.write(id, bytes);
  const { id: workId } = await me.newWork();
  const size = contentType === 'video/mp4' ? { width: 360, height: 640 } : {};
  await studio.db
    .insertInto('media_files')
    .values({
      id,
      request_id: crypto.randomUUID(),
      work_id: workId,
      content_type: contentType,
      byte_size: bytes.length,
      duration_ms: 1000,
      ...size,
    })
    .execute();
  return id;
}

async function makeFile(name: string, args: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-thumbnail-'));
  try {
    await runFfmpeg(args, join(directory, name));
    return await readFile(join(directory, name));
  } finally {
    await rm(directory, { recursive: true });
  }
}

test('图片按比例缩小，存在磁盘上，第二次直接用；比要的还小时不放大', async () => {
  const id = await addImage(await makeImage({ width: 1200, height: 1600, color: '#3f7a28' }));
  const response = await read(id);
  expect(response.statusCode).toBe(200);
  expect(response.headers).toMatchObject({
    'content-type': 'image/webp',
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-cache',
  });
  expect(String(response.headers['content-security-policy'])).toContain('sandbox');
  expect(await sharp(response.rawPayload).metadata()).toMatchObject({ width: 320, height: 427 });
  expect(await saved()).toEqual([`${id}-320.webp`]);

  // 原图不在了也读得到，说明没有再做一次。
  await rm(join(studio.mediaDirectory, id));
  expect((await read(id)).rawPayload.equals(response.rawPayload)).toBe(true);

  const small = await addImage(await makeImage({ width: 300, height: 400 }));
  const { width } = await sharp((await read(small, 640)).rawPayload).metadata();
  expect(width).toBe(300);
});

test('手机照片转正之后再缩小', async () => {
  const photo = await sharp(await makeImage({ width: 800, height: 600 }))
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const { rawPayload } = await read(await addImage(photo), 160);
  expect(await sharp(rawPayload).metadata()).toMatchObject({ width: 160, height: 213 });
});

test('视频取开头的一帧，同时要几次只做一次', async () => {
  const source = ['-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=1:r=24', '-pix_fmt', 'yuv420p'];
  const id = await addMedia(await makeFile('video.mp4', source), 'video/mp4');
  const responses = await Promise.all([read(id), read(id), read(id)]);
  for (const { statusCode, rawPayload } of responses) {
    expect(statusCode).toBe(200);
    expect(rawPayload.equals(responses[0]?.rawPayload ?? Buffer.alloc(0))).toBe(true);
  }
  const picture = sharp(responses[0]?.rawPayload);
  expect(await picture.metadata()).toMatchObject({ width: 320, height: 569 });
  const [red, green] = (await picture.stats()).channels;
  expect([(red?.mean ?? 0) > 200, (green?.mean ?? 255) < 40]).toEqual([true, true]);
  expect(await saved()).toEqual([`${id}-320.webp`]);
  expect(await readdir(join(studio.mediaDirectory, '.tmp'))).toEqual([]);
});

test('从视频中间取一帧：几个镜头合成一段时，后面的不会和第一个一样；超出视频的不做', async () => {
  // 前半秒是红的，后半秒是蓝的。
  const source = [
    ...['-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=0.5:r=24'],
    ...['-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=0.5:r=24'],
    ...['-filter_complex', '[0:v][1:v]concat=n=2:v=1[v]', '-map', '[v]', '-pix_fmt', 'yuv420p'],
  ];
  const id = await addMedia(await makeFile('two.mp4', source), 'video/mp4');
  const colorAt = async (at: number) => {
    const { rawPayload } = await read(id, `160&at=${at}`);
    const [red, , blue] = (await sharp(rawPayload).stats()).channels;
    return (red?.mean ?? 0) > (blue?.mean ?? 0) ? 'red' : 'blue';
  };
  expect([await colorAt(0), await colorAt(500)]).toEqual(['red', 'blue']);
  expect(await saved()).toHaveLength(2);
  expect((await read(id, '160&at=1000')).statusCode).toBe(404);
  for (const at of ['50', '-100', 'abc', '1.5']) {
    expect([at, (await read(id, `160&at=${at}`)).statusCode]).toEqual([at, 400]);
  }
  // 图片没有先后。
  expect((await read(await addImage(await makeImage()), '160&at=100')).statusCode).toBe(404);
  await studio.media.remove(id);
  expect(await saved()).toEqual([]);
});

test('还在排队的，人都走了就不做；还有人在等的照样做好', async () => {
  const source = ['-f', 'lavfi', '-i', 'testsrc=s=360x640:d=5:r=24', '-pix_fmt', 'yuv420p'];
  const bytes = await makeFile('long.mp4', source);
  const ids = Array.from({ length: 12 }, () => crypto.randomUUID());
  for (const id of ids) await studio.media.write(id, bytes);
  const thumbnails = createThumbnails(studio.media);
  const frame = { width: 160, atMs: 0 } as const;
  const gone = new AbortController();
  const stay = new AbortController();
  const get = (id: string, { signal }: AbortController) =>
    thumbnails.read({ id, contentType: 'video/mp4' }, frame, signal);
  const all = Promise.allSettled(ids.map((id) => get(id, gone)));
  // 最后一张还有另一个人在等。
  const last = get(ids.at(-1) ?? '', stay);
  await expect.poll(async () => (await saved()).length).toBeGreaterThan(0);
  gone.abort();
  expect((await last).length).toBeGreaterThan(0);
  const results = await all;
  // 已经开始做的几张会做完，其余的没有做。
  expect(results.filter(({ status }) => status === 'rejected').length).toBeGreaterThan(0);
  expect((await saved()).length).toBeLessThan(ids.length);
  // 之后再要，重新做一张，不受上次中断的影响。
  const undone = ids[results.findIndex(({ status }) => status === 'rejected')] ?? '';
  expect((await get(undone, stay)).length).toBeGreaterThan(0);
});

test('声音没有画面；文件坏了或者找不到时说明，不留下缓存', async () => {
  const source = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1'];
  const audio = await read(await addMedia(await makeFile('a.wav', source), 'audio/wav'));
  expect([audio.statusCode, audio.json().message]).toEqual([404, '这个文件没有画面']);

  const broken = await read(await addMedia(Buffer.from('不是视频'), 'video/mp4'));
  expect([broken.statusCode, broken.json().message]).toEqual([404, '这个文件的小图做不出来']);
  for (const { headers } of [audio, broken]) {
    expect([headers['cache-control'], headers.etag]).toEqual(['no-store', undefined]);
  }
  expect((await read(crypto.randomUUID())).statusCode).toBe(404);
  expect(await saved()).toEqual([]);
});

test('只有写明的几种宽度，地址里不能带路径', async () => {
  const id = await addImage(await makeImage());
  for (const width of [0, 321, -160, '', 'abc', '1e99', '160&width=320', '160&other=1']) {
    expect([width, (await read(id, width)).statusCode]).toEqual([width, 400]);
  }
  expect((await me.send('GET', `/api/media/${id}/thumbnail`)).statusCode).toBe(400);
  expect((await read('..%2F..%2Fpackage.json')).statusCode).toBe(400);
  expect(await saved()).toEqual([]);
});

test('没有改动时不重新传；没有登录、退出之后，留着的也不给用', async () => {
  const id = await addImage(await makeImage());
  const etag = String((await read(id)).headers.etag);
  const again = await read(id, 320, { 'if-none-match': etag });
  expect([again.statusCode, again.rawPayload.length]).toEqual([304, 0]);
  expect((await read(id, 160, { 'if-none-match': etag })).statusCode).toBe(200);

  const url = `/api/media/${id}/thumbnail?width=320`;
  const headers = { 'if-none-match': etag };
  expect((await studio.browser().send('GET', url, { headers })).statusCode).toBe(401);
  await me.send('DELETE', '/api/session');
  expect((await read(id, 320, headers)).statusCode).toBe(401);
});

test('删除媒体文件时，小图一起删', async () => {
  const id = await addImage(await makeImage());
  await read(id, 160);
  await read(id, 640);
  expect(await saved()).toHaveLength(2);
  await studio.media.remove(id);
  expect(await saved()).toEqual([]);
});
