import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';

const run = promisify(execFile);

export interface FfmpegPair {
  ffmpeg: string;
  ffprobe: string;
}

/** 在 PATH 里找，和终端里敲命令找到的是同一个。 */
export function findOnPath(name: string, path = process.env.PATH ?? ''): string | null {
  for (const directory of path.split(delimiter)) {
    if (isAbsolute(directory) && existsSync(join(directory, name))) return join(directory, name);
  }
  return null;
}

/**
 * 真的用一遍 studio 要的功能，返回缺什么，都有时返回 null。各家编译的差别很大：有的没有 libx264，有的读不了
 * PNG，只看版本看不出来。
 */
export async function whatFfmpegLacks({ ffmpeg, ffprobe }: FfmpegPair): Promise<string | null> {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-ffmpeg-'));
  const options = { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 };
  try {
    const picture = join(directory, 'picture.png');
    const raw = join(directory, 'layer.rgba');
    const video = join(directory, 'out.mp4');
    await writeFile(picture, tinyPng());
    await writeFile(raw, Buffer.alloc(64 * 64 * 4, 0x80));
    await run(
      ffmpeg,
      [
        ...['-v', 'error', '-nostdin'],
        ...['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '64x64', '-i', raw],
        ...['-i', picture, '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1'],
        '-filter_complex',
        [
          '[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,loop=-1:1,fps=8,trim=end_frame=9[scene]',
          '[scene][1:v]overlay,fps=24,tpad=stop_mode=clone:stop=1,format=yuv420p[picture]',
          '[2:a]aresample=48000,aformat=channel_layouts=mono,adelay=100[voice]',
          '[voice]amix=inputs=1:normalize=0,apad,atrim=end_sample=48000,alimiter=level=disabled,ebur128=metadata=1[sound]',
        ].join(';'),
        ...['-map', '[picture]', '-map', '[sound]', '-t', '1'],
        ...['-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart'],
        video,
      ],
      options,
    );
    await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', video, '-f', 'null', '-'], options);
    const probed = await run(
      ffprobe,
      ['-v', 'error', '-of', 'json', '-show_entries', 'stream=codec_name', video],
      options,
    );
    const names = (JSON.parse(probed.stdout) as { streams: { codec_name: string }[] }).streams;
    if (names.map((one) => one.codec_name).join() !== 'h264,aac') return 'ffprobe 认不出做好的视频';
    // 导出成片时，用它把编好的各个镜头接起来。
    const { stdout: demuxers } = await run(ffmpeg, ['-v', 'error', '-demuxers'], options);
    if (!/^\s*D\S*\s+concat\s/m.test(demuxers)) return '不能把几段视频接起来';
    const { stdout: decoders } = await run(ffmpeg, ['-v', 'error', '-decoders'], options);
    return /^\s*A\S+\s+mp3/m.test(decoders) ? null : '读不了 MP3';
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string };
    const text = stderr?.trim() || message;
    if (/libx264/.test(text)) return '没有 libx264，做不了视频';
    return `试做一段视频没有成功：${text.split('\n')[0]?.slice(0, 200)}`;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 一张 2×2 的 PNG，不用另外带文件。 */
function tinyPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const pixels = deflateSync(
    Buffer.alloc(2 * (1 + 2 * 3), 0x40)
      .fill(0, 0, 1)
      .fill(0, 7, 8),
  );
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
