import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  createDiskMediaStore,
  describeAudioVideo,
  fitImage,
  inspectAudioVideo,
  mixSpeech,
  runFfmpeg,
  UnsuitableMediaError,
} from '@green-fruit/media';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';

const run = promisify(execFile);
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-av-'));
});
afterAll(() => rm(directory, { recursive: true }));
const at = (name: string) => join(directory, name);

const tone = (name: string, seconds: number) =>
  runFfmpeg(
    ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-af', 'volume=4'],
    at(name),
  );

async function loudness(path: string, start: number, end: number) {
  const { stderr } = await run('ffmpeg', [
    ...['-hide_banner', '-i', path, '-af', `atrim=${start}:${end},volumedetect`],
    ...['-f', 'null', '-'],
  ]);
  return Number(/max_volume: (\S+) dB/.exec(stderr)?.[1]);
}

test('配音按各自的时间排好，其余是静音，总长正好', async () => {
  await tone('a.wav', 1);
  await tone('b.wav', 0.5);
  const clips = [
    { path: at('a.wav'), startMs: 300 },
    { path: at('b.wav'), startMs: 3200 },
  ];
  await mixSpeech(clips, 5000, at('mixed.wav'));
  expect(await inspectAudioVideo(at('mixed.wav'))).toEqual({
    contentType: 'audio/wav',
    durationMs: 5000,
    width: null,
    height: null,
  });
  for (const [start, end] of [
    [0, 0.28],
    [1.35, 3.15],
    [3.75, 5],
  ] as const) {
    expect(await loudness(at('mixed.wav'), start, end)).toBeLessThan(-80);
  }
  const alone = await loudness(at('a.wav'), 0, 1);
  for (const [start, end] of [
    [0.4, 1.2],
    [3.25, 3.65],
  ] as const) {
    // 混在一起时音量不变小。
    expect(Math.abs((await loudness(at('mixed.wav'), start, end)) - alone)).toBeLessThan(1);
  }
});

test('按内容识别音频和视频，不完整的、别的格式的都拒绝', async () => {
  await tone('voice.mp3', 1);
  expect((await inspectAudioVideo(at('voice.mp3'))).contentType).toBe('audio/mpeg');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1'], at('video.mp4'));
  expect(await inspectAudioVideo(at('video.mp4'))).toMatchObject({
    contentType: 'video/mp4',
    durationMs: 1000,
    width: 320,
    height: 240,
  });
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1'], at('video.mkv'));
  await writeFile(at('page.mp4'), '<!doctype html><script>alert(1)</script>');
  await writeFile(at('list.mp4'), '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:1/secret\n');
  await writeFile(at('picture.mp4'), await makeImage());
  for (const name of ['video.mkv', 'page.mp4', 'list.mp4', 'picture.mp4']) {
    await expect(inspectAudioVideo(at(name)), name).rejects.toThrow(UnsuitableMediaError);
  }
});

const LIMITS = { maxSide: 5760, maxPixels: null, maxBytes: 30_000_000 };
test('参考图转正、等比缩小；本来就合适的不处理；原图不变', async () => {
  const sideways = await sharp(await makeImage({ width: 800, height: 600, format: 'jpeg' }))
    .withMetadata({ orientation: 6 })
    .toBuffer();
  await writeFile(at('sideways.jpg'), sideways);
  const upright = await fitImage(at('sideways.jpg'), LIMITS);
  expect(await sharp(upright as Buffer).metadata()).toMatchObject({
    width: 600,
    height: 800,
    format: 'jpeg',
  });
  expect((await sharp(upright as Buffer).metadata()).orientation ?? 1).toBe(1);

  await writeFile(at('large.png'), await makeImage({ width: 7200, height: 3000 }));
  expect(await sharp((await fitImage(at('large.png'), LIMITS)) as Buffer).metadata()).toMatchObject(
    {
      width: 5760,
      height: 2400,
    },
  );
  await writeFile(at('fine.webp'), await makeImage({ format: 'webp' }));
  expect(await fitImage(at('fine.webp'), LIMITS)).toBeNull();
});

test('总像素或文件大小超过上限时也缩小', async () => {
  await writeFile(at('wide.jpg'), await makeImage({ width: 5000, height: 4000, format: 'jpeg' }));
  const pixels = await fitImage(at('wide.jpg'), { ...LIMITS, maxPixels: 16_000_000 });
  const { width, height } = await sharp(pixels as Buffer).metadata();
  expect(width * height).toBeLessThanOrEqual(16_000_000);
  expect(width / height).toBeCloseTo(1.25, 2);

  // 随机的杂点压缩不了，重新编码后仍然很大，要一直缩到放得下。
  const noise = Buffer.from(Array.from({ length: 600 * 400 * 3 }, () => Math.random() * 256));
  await sharp(noise, { raw: { width: 600, height: 400, channels: 3 } })
    .png()
    .toFile(at('noise.png'));
  const small = await fitImage(at('noise.png'), { ...LIMITS, maxBytes: 200_000 });
  expect(small?.byteLength).toBeLessThan(200_000);
});

test('很大的文件边收边写，不整个放进内存；也能只读其中一段', async () => {
  const media = await createDiskMediaStore(at('store'));
  const id = crypto.randomUUID();
  const chunk = Buffer.alloc(1024 * 1024, 7);
  const count = 300;
  let peak = 0;
  const before = process.memoryUsage().rss;
  async function* content() {
    for (let index = 0; index < count; index += 1) {
      peak = Math.max(peak, process.memoryUsage().rss);
      yield chunk;
    }
    yield Buffer.from('结尾');
  }
  await media.write(id, content());
  expect(peak - before).toBeLessThan(150 * 1024 * 1024);
  const start = count * chunk.length;
  const tail = await (await media.read(id, { start, end: start + 5 }))?.toArray();
  expect(Buffer.concat(tail ?? []).toString()).toBe('结尾');
});

test('写到一半来源断开时报错，不留下残片', async () => {
  const media = await createDiskMediaStore(at('broken'));
  const id = crypto.randomUUID();
  async function* content() {
    yield Buffer.from('一半');
    throw new Error('连接断开');
  }
  await expect(media.write(id, content())).rejects.toThrow('连接断开');
  expect(await media.read(id)).toBeNull();
});

test('只有一部分的文件都查得出来，哪怕开头写的时长是完整的', async () => {
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', 'testsrc=s=320x240:d=6', '-f', 'lavfi', '-i', 'sine=d=6'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'],
    ],
    at('whole.mp4'),
  );
  await tone('whole.wav', 6);
  await tone('whole.mp3', 6);
  for (const name of ['whole.mp4', 'whole.wav', 'whole.mp3']) {
    const info = await inspectAudioVideo(at(name), 6000);
    expect(Math.abs(info.durationMs - 6000), name).toBeLessThan(100);
    const bytes = await readFile(at(name));
    for (const part of [0.9, 0.5, 0.2]) {
      await writeFile(at(`part-${name}`), bytes.subarray(0, bytes.length * part));
      await expect(inspectAudioVideo(at(`part-${name}`), 6000), `${name} ${part}`).rejects.toThrow(
        UnsuitableMediaError,
      );
    }
    await expect(inspectAudioVideo(at(name), 9000), name).rejects.toThrow('供应商说的是 9 秒');
  }
});

test('声音比画面短的视频能用；画面比声音短的不能', async () => {
  const make = (name: string, picture: number, sound: number) =>
    runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `testsrc=s=320x240:d=${picture}`],
        ...['-f', 'lavfi', '-i', `sine=d=${sound}`, '-pix_fmt', 'yuv420p'],
      ],
      at(name),
    );
  await make('quiet-end.mp4', 4, 2);
  await make('no-picture.mp4', 2, 4);
  expect((await inspectAudioVideo(at('quiet-end.mp4'), 4000)).durationMs).toBe(4000);
  await expect(inspectAudioVideo(at('no-picture.mp4'), 4000)).rejects.toThrow(
    // 各版本的 FFmpeg 算不算最后一帧的时长不一样，相差几十毫秒。
    /能播放 (2|1\.9\d*) 秒，文件自己写的是 4 秒/,
  );
});

test('没有通过检查的文件，说得出还能播放多久；打不开的没有', async () => {
  // 一边生成一边传的 WAV，开头写不出总长，检查太严会拒绝，其实是完整的。
  const { stdout } = await run('ffmpeg', ['-f', 'lavfi', '-i', 'sine=d=3', '-f', 'wav', '-'], {
    encoding: 'buffer',
  });
  await writeFile(at('streamed.wav'), stdout);
  await expect(inspectAudioVideo(at('streamed.wav'))).rejects.toThrow(UnsuitableMediaError);
  const streamed = await describeAudioVideo(at('streamed.wav'));
  expect(streamed?.contentType).toBe('audio/wav');
  expect(Math.abs((streamed?.durationMs ?? 0) - 3000)).toBeLessThan(100);
  await tone('long.wav', 6);
  const bytes = await readFile(at('long.wav'));
  await writeFile(at('half.wav'), bytes.subarray(0, bytes.length / 2));
  const half = await describeAudioVideo(at('half.wav'));
  expect(Math.abs((half?.durationMs ?? 0) - 3000)).toBeLessThan(100);
  await writeFile(at('page.wav'), '<html>');
  expect(await describeAudioVideo(at('page.wav'))).toBeNull();
});

test('画面完整、只缺声音结尾的视频也查得出来', async () => {
  // 画面和声音各自连续存放，画面在前。
  await runFfmpeg(
    [
      ...['-f', 'lavfi', '-i', 'testsrc=s=320x240:d=6', '-f', 'lavfi', '-i', 'anoisesrc=d=6'],
      ...['-pix_fmt', 'yuv420p', '-b:a', '128k', '-frag_duration', '10000000'],
      ...['-movflags', 'empty_moov+separate_moof'],
    ],
    at('sound-last.mp4'),
  );
  await inspectAudioVideo(at('sound-last.mp4'), 6000);
  const bytes = await readFile(at('sound-last.mp4'));
  // 正好断在两个声音包之间，解码时不会报错，只有和写明的长度核对才知道。
  const { stdout } = await run('ffprobe', [
    ...['-v', 'error', '-select_streams', 'a', '-show_entries', 'packet=pos', '-of', 'csv=p=0'],
    at('sound-last.mp4'),
  ]);
  const end = Number.parseInt(stdout.trim().split('\n').at(-60) ?? '', 10);
  await writeFile(at('sound-cut.mp4'), bytes.subarray(0, end));
  await expect(inspectAudioVideo(at('sound-cut.mp4'), 6000)).rejects.toThrow('写明的声音');
});

test('调用 FFmpeg 时不把服务器的密钥传给它', async () => {
  const command = at('ffmpeg');
  await writeFile(command, '#!/bin/sh\nenv > "$(dirname "$0")/env.txt"\n', { mode: 0o755 });
  vi.stubEnv('PATH', `${dirname(command)}:${process.env.PATH}`);
  vi.stubEnv('SECRETS_KEY', 'secrets-key-value');
  vi.stubEnv('PGPASSWORD', 'database-password-value');
  try {
    await runFfmpeg([], at('unused'));
  } finally {
    vi.unstubAllEnvs();
  }
  const passed = await readFile(at('env.txt'), 'utf8');
  expect(passed).toContain('PATH=');
  expect(passed).not.toMatch(/SECRETS_KEY|secrets-key-value|database-password-value/);
});
