import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';

/** 一段在别处做好的视频，带着声音和地点信息。平常是横的、24 帧的 H.264，画面每一帧都不一样。 */
export async function makeVideo({
  extension = 'mp4',
  seconds = 2,
  size = '640x360',
  rate = '24',
  hasSound = true,
  /** 怎样编码。 */
  codec = ['-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p'] as string[],
  sound = ['-c:a', 'aac'] as string[],
  /** 读进来之前的选项，和画面的滤镜。 */
  filter = '',
  options = [] as string[],
} = {}): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-video-'));
  try {
    const path = join(directory, `video.${extension}`);
    await runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${rate}:duration=${seconds}`],
        ...(hasSound
          ? ['-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=44100:duration=${seconds}`]
          : []),
        ...(filter ? ['-vf', filter] : []),
        ...[...codec, ...(hasSound ? sound : [])],
        ...['-metadata', 'location=+31.23+121.47/', '-metadata', 'title=家里拍的', ...options],
      ],
      path,
    );
    return await readFile(path);
  } finally {
    await rm(directory, { recursive: true });
  }
}
