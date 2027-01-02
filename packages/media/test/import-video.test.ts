import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { makeVideo } from '../../../test/support/videos.ts';
import { convertVideo, UnsuitableMediaError } from '../src/index.ts';

const run = promisify(execFile);
// 真的编码，GitHub 的机器忙的时候要慢好几倍。
vi.setConfig({ testTimeout: 60_000 });
let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-import-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));
let count = 0;
const nextPath = (extension = 'bin') => {
  count += 1;
  return join(directory, `${count}.${extension}`);
};

async function convert(content: Buffer, aspectRatio: '16:9' | '9:16' = '16:9') {
  const [source, output] = [nextPath(), nextPath('mp4')];
  await writeFile(source, content);
  return { ...(await convertVideo(source, output, { aspectRatio })), source, output };
}
const refuse = (content: Buffer, aspectRatio?: '16:9' | '9:16') =>
  convert(content, aspectRatio).then(
    () => '收下了',
    (error) => (error instanceof UnsuitableMediaError ? error.message : Promise.reject(error)),
  );
interface Stream {
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
  nb_read_packets: string;
  sample_rate?: string;
}
async function probe(path: string) {
  const args = ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', '-count_packets'];
  const { stdout } = await run('ffprobe', [...args, path]);
  return JSON.parse(stdout) as {
    streams: Stream[];
    format: { duration: string; tags?: Record<string, string> };
  };
}
/** 每一帧画面的校验值，原样留下的应该一帧都不变。 */
async function frameHashes(path: string) {
  const args = ['-v', 'error', '-i', path, '-map', '0:v:0', '-f', 'framemd5', '-'];
  const { stdout } = await run('ffmpeg', args);
  return stdout.split('\n').flatMap((line) => (line.startsWith('0') ? line.split(',').at(-1) : []));
}

test('浏览器放得了的 H.264：画面一帧都不动，声音转成 AAC，地点和标题这些都去掉', async () => {
  const { output, source, ...info } = await convert(await makeVideo({ seconds: 2 }));
  expect(info).toMatchObject({
    ...{ contentType: 'video/mp4', width: 640, height: 360, frameRate: 24, isOriginal: true },
    durationMs: 2000,
  });
  expect(await frameHashes(output)).toEqual(await frameHashes(source));
  const { streams, format } = await probe(output);
  expect(streams.map(({ codec_name }) => codec_name)).toEqual(['h264', 'aac']);
  expect(streams[1]?.sample_rate).toBe('48000');
  expect(JSON.stringify(format.tags ?? {})).not.toMatch(/31\.23|家里/);
  // 索引在最前面，网页不用下完就能放。
  const bytes = await readFile(output);
  expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
});

test('放不了的都转成 H.264，帧数不变：HEVC、10 位、ProRes、VP9、MKV、竖着拍横着存的、隔行的', async () => {
  const cases = [
    { extension: 'mp4', codec: ['-c:v', 'libx265', '-x265-params', 'log-level=none'] },
    { extension: 'mp4', codec: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p10le'] },
    { extension: 'mov', codec: ['-c:v', 'prores_ks'], sound: ['-c:a', 'pcm_s16le'] },
    {
      extension: 'webm',
      codec: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime'],
      sound: ['-c:a', 'libopus'],
    },
    { extension: 'mkv', codec: ['-c:v', 'libx264', '-pix_fmt', 'yuv444p'] },
    { extension: 'mp4', codec: ['-c:v', 'libx264', '-flags', '+ildct+ilme', '-x264opts', 'tff=1'] },
  ];
  await Promise.all(
    cases.map(async (one) => {
      const { output, ...info } = await convert(await makeVideo({ ...one, seconds: 1.5 }));
      const name = one.codec.join(' ');
      expect(info, name).toMatchObject({
        ...{ isOriginal: false, frameRate: 24, width: 640, height: 360 },
      });
      const { streams } = await probe(output);
      expect(streams[0], name).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p' });
      expect(streams[0]?.nb_read_packets, name).toBe('36');
    }),
  );
});

test('横竖看转正之后的；像素不是方的拉开算；长边最多缩到 1920', async () => {
  const sideways = join(directory, 'sideways.mp4');
  const plain = join(directory, 'plain.mp4');
  await writeFile(plain, await makeVideo({ seconds: 1 }));
  await run('ffmpeg', [
    '-v',
    'error',
    '-display_rotation',
    '90',
    '-i',
    plain,
    '-c',
    'copy',
    sideways,
  ]);
  const turned = await readFile(sideways);
  expect(await refuse(turned)).toContain('这个视频是竖的（360×640）');
  expect(await convert(turned, '9:16')).toMatchObject({
    width: 360,
    height: 640,
    isOriginal: false,
  });

  const squeezed = await makeVideo({ size: '480x480', filter: 'setsar=16/9', seconds: 1 });
  expect(await convert(squeezed)).toMatchObject({ width: 854, height: 480, isOriginal: false });
  const large = await makeVideo({ size: '2560x1440', seconds: 1 });
  expect(await convert(large)).toMatchObject({ width: 1920, height: 1080, isOriginal: false });
});

test('每秒几帧照视频真的来；一会儿快一会儿慢的定成最接近的一种', async () => {
  const at = async (rate: string) =>
    (await convert(await makeVideo({ rate, seconds: 1 }))).frameRate;
  expect(await Promise.all(['25', '30000/1001', '60'].map(at))).toEqual([25, 29.97, 60]);
  // 手机录的：后一半每秒少了一半的帧。
  const uneven = await makeVideo({
    ...{ seconds: 2, rate: '30' },
    filter: "select='lt(t,1)+not(mod(n,2))'",
    options: ['-fps_mode', 'vfr'],
  });
  const made = await convert(uneven);
  expect(made.isOriginal).toBe(false);
  expect(made.frameRate).toBe(30);
  expect(Math.abs(made.durationMs - 2000)).toBeLessThan(100);
});

test('声音比画面长的裁掉，没有声音的也收', async () => {
  const silent = await convert(await makeVideo({ hasSound: false, seconds: 1 }));
  expect((await probe(silent.output)).streams).toHaveLength(1);
  const [video, sound] = [join(directory, 'v.mp4'), join(directory, 'long.mp4')];
  await writeFile(video, await makeVideo({ hasSound: false, seconds: 2 }));
  await run('ffmpeg', [
    ...['-v', 'error', '-i', video, '-f', 'lavfi', '-i', 'sine=duration=6', '-c:v', 'copy'],
    ...['-c:a', 'aac', sound],
  ]);
  const { output } = await convert(await readFile(sound));
  expect(Math.abs(Number((await probe(output)).format.duration) - 2)).toBeLessThan(0.1);
});

test('嘴和声音不错开：画面比声音晚出来的，前面用第一帧补上，闪光和“嘀”还在同一刻', async () => {
  /** 第 1 秒闪一下、嘀一声，各 0.2 秒；画面整个晚出来 late 秒，里面的闪光也照着提前。 */
  const made = async (extension: string, codec: string[], late: number) => {
    const path = nextPath(extension);
    const flash = `between(t,${1 - late},${1.2 - late})`;
    await run('ffmpeg', [
      ...['-v', 'error', '-itsoffset', String(late), '-f', 'lavfi', '-i'],
      `color=black:size=640x360:rate=25:duration=${2.5 - late},drawbox=color=white:t=fill:enable='${flash}'`,
      ...[
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=1000:duration=2.5,volume=0:enable='not(between(t,1,1.2))'`,
      ],
      // 不然写 MP4 时，FFmpeg 自己就把前面补上了。
      ...['-fps_mode', 'passthrough'],
      ...['-map', '0:v', '-map', '1:a', ...codec, '-pix_fmt', 'yuv420p', '-c:a', 'aac', path],
    ]);
    return readFile(path);
  };
  /** 亮起来和响起来各在第几秒。 */
  const momentsOf = async (path: string) => {
    const options = { encoding: 'buffer', maxBuffer: 2 ** 26 } as const;
    const read = (...args: string[]) =>
      run('ffmpeg', ['-v', 'error', '-i', path, ...args, '-'], options);
    const { stdout: picture } = await read(
      ...['-vf', 'fps=100:start_time=0,scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo'],
    );
    const { stdout: sound } = await read(
      ...['-af', 'aresample=8000:async=1:first_pts=0', '-ac', '1', '-f', 's16le'],
    );
    const samples = new Int16Array(
      sound.buffer.slice(sound.byteOffset, sound.byteOffset + sound.length),
    );
    return [
      picture.findIndex((level) => level > 128) / 100,
      samples.findIndex((sample) => Math.abs(sample) > 1000) / 8000,
    ] as const;
  };
  const h264 = ['-c:v', 'libx264'];
  const hevc = ['-c:v', 'libx265', '-x265-params', 'log-level=error'];
  for (const [extension, codec, late] of [
    ['mkv', h264, 0.5],
    ['mp4', h264, 0.5],
    ['mp4', hevc, 0.5],
    ['mp4', hevc, 0],
    ['mp4', h264, 0],
  ] as const) {
    const name = `${extension} ${codec[1]} 晚 ${late} 秒`;
    const { output, durationMs, isOriginal } = await convert(
      await made(extension, [...codec], late),
    );
    const [flash, beep] = await momentsOf(output);
    expect(Math.abs(flash - beep), name).toBeLessThan(0.06);
    expect(Math.abs(flash - 1), name).toBeLessThan(0.1);
    expect(Math.abs(durationMs - 2500), name).toBeLessThan(100);
    expect(isOriginal, name).toBe(codec === h264 && late === 0);
  }
});

test('不能用的写明哪里不对：横竖不对、太小、太短、太长、只有声音、只有一张画面、坏的、别的格式', async () => {
  const good = await makeVideo({ seconds: 2 });
  expect(await refuse(good, '9:16')).toBe(
    '这部作品是竖的（9:16），这个视频是横的（640×360）。请用竖的',
  );
  expect(await refuse(await makeVideo({ size: '320x180' }))).toContain('画面太小（320×180）');
  expect(await refuse(await makeVideo({ seconds: 0.2 }))).toContain('太短');
  expect(
    await refuse(await makeVideo({ seconds: 200, rate: '5', size: '432x240', hasSound: false })),
  ).toContain('一个镜头最多 3 分钟');
  const sound = join(directory, 'sound.m4a');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2', sound]);
  expect(await refuse(await readFile(sound))).toContain('只有声音，没有画面');
  const still = await makeVideo({ seconds: 1, rate: '1', hasSound: false });
  expect(await refuse(still)).toContain('只有一张画面');

  // 只下载了一半；中间坏了一截；写着 mp4 其实是文字。
  expect(await refuse(good.subarray(0, good.length / 2))).toMatch(/不完整/);
  const indexed = await makeVideo({ seconds: 2, options: ['-movflags', '+faststart'] });
  expect(await refuse(indexed.subarray(0, indexed.length * 0.6))).toMatch(/不完整|已损坏/);
  const broken = Buffer.from(good);
  broken.fill(0x55, Math.floor(good.length * 0.4), Math.floor(good.length * 0.7));
  expect(await refuse(broken)).toMatch(/不完整|已损坏/);
  expect(await refuse(Buffer.from('不是视频'.repeat(100)))).toContain('不是能识别的视频');
  expect(await refuse(Buffer.alloc(0))).toContain('不是能识别的视频');
});

test('会去读别的文件的格式不认：播放列表、拼接清单，写着网址或者本机文件的都一样', async () => {
  const secret = join(directory, 'secret.mp4');
  await writeFile(secret, await makeVideo({ seconds: 1 }));
  for (const text of [
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${secret}\n#EXT-X-ENDLIST\n`,
    '#EXTM3U\n#EXTINF:2,\nhttp://127.0.0.1:9/a.ts\n#EXT-X-ENDLIST\n',
    `ffconcat version 1.0\nfile '${secret}'\n`,
  ]) {
    expect(await refuse(Buffer.from(text)), text).toContain('不是能识别的视频');
  }
});

test('中途停下就不再转，抛出的是停下的原因', async () => {
  const [source, output] = [nextPath(), nextPath('mp4')];
  await writeFile(source, await makeVideo({ seconds: 2 }));
  const stopped = AbortSignal.abort(new Error('主人让它停下'));
  const made = convertVideo(source, output, { aspectRatio: '16:9', signal: stopped });
  await expect(made).rejects.not.toBeInstanceOf(UnsuitableMediaError);
});
