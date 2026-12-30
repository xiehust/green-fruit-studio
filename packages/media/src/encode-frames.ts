import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setPriority } from 'node:os';
import { passedEnv } from './audio-video.ts';

/** 比别的程序让一步，画的时候网页和别的任务不会变卡。 */
const NICE = 10;

/**
 * 把一张张画好的图编成一段没有声音的 MP4。每张是一个点四个字节（RGBA）。FFmpeg 来不及时，后面的先不画，所以内存里
 * 总是只有几张。
 */
export async function encodeFrames(
  output: string,
  { width, height, fps }: { width: number; height: number; fps: number },
  frames: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const child = spawn(
    'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps)],
      ...['-i', 'pipe:0', '-an'],
      ...['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p'],
      ...['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-profile:v', 'high'],
      ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'],
      ...['-movflags', '+faststart', '-f', 'mp4', output],
    ],
    { env: passedEnv(), signal, stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let problem = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    problem = (problem + text).slice(-2000);
  });
  child.on('spawn', () => {
    try {
      if (child.pid) setPriority(child.pid, NICE);
    } catch {
      // 让不了就算了，例如它已经结束。
    }
  });
  const ended = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else {
        const reason = signal.aborted
          ? signal.reason
          : `ffmpeg 失败：${problem.trim().slice(-500)}`;
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      }
    });
  });
  // 写到一半它就退出时，由上面的 close 说明原因，不用管道自己的错误。
  child.stdin.on('error', () => {});
  ended.catch(() => {});
  try {
    for await (const frame of frames) {
      if (child.exitCode !== null || child.stdin.destroyed) break;
      if (!child.stdin.write(frame)) await Promise.race([once(child.stdin, 'drain'), ended]);
    }
    child.stdin.end();
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  await ended;
}
