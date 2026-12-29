import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describeBytes } from './files.ts';
import { messageOf, Problem } from './problem.ts';

export interface Download {
  url: string;
  sha256: string;
  bytes: number;
}

/** 这么久没有收到新内容，就当作断了。 */
const STALLED_MS = 60_000;

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export const fileNameOf = ({ url }: Pick<Download, 'url'>) => basename(new URL(url).pathname);

/**
 * 下载一个文件到 directory，核对校验值之后才用这个名字，所以有这个名字的一定是完整的、对的。没有下载完的
 * 留在 .part 里，下次接着下。offline 里有同名的就用它，照样核对。
 */
export async function download(
  file: Download,
  directory: string,
  {
    offline,
    say = console.log,
    stalledMs = STALLED_MS,
  }: { offline?: string | undefined; say?: (text: string) => void; stalledMs?: number } = {},
): Promise<string> {
  const name = fileNameOf(file);
  const path = join(directory, name);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    if ((await sha256Of(path)) === file.sha256) return path;
    await rm(path);
  }
  const unfinished = `${path}.part`;
  const given = offline ? join(offline, name) : null;
  if (given && existsSync(given)) {
    await copyFile(given, unfinished);
    return check(unfinished, path, file, `${given} 的校验值不对，没有用它`);
  }
  say(`下载 ${name}（${describeBytes(file.bytes)}）`);
  await fetchRest(file, unfinished, stalledMs);
  return check(
    unfinished,
    path,
    file,
    `${name} 下载下来的内容不对，已经删掉，没有用它。请换个网络再试一次`,
  );
}

async function check(unfinished: string, path: string, { sha256 }: Download, problem: string) {
  if ((await sha256Of(unfinished)) !== sha256) {
    await rm(unfinished);
    throw new Problem(problem);
  }
  await rename(unfinished, path);
  return path;
}

async function fetchRest(file: Download, unfinished: string, stalledMs: number): Promise<void> {
  const had = await stat(unfinished).then(
    ({ size }) => size,
    () => 0,
  );
  // 上次可能已经下完，只是还没有核对。多出来的一定是坏的，从头来。
  if (had === file.bytes) return;
  const from = had < file.bytes ? had : 0;
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), stalledMs);
  try {
    const response = await fetch(file.url, {
      signal: stalled.signal,
      headers: from > 0 ? { range: `bytes=${from}-` } : {},
    });
    if (!response.ok || !response.body) throw new Error(`网站回答 ${response.status}`);
    // 有的网站不支持接着下载，会从头给。
    const isRest = response.status === 206;
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    const watch = new Transform({
      transform(chunk, _encoding, done) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(), stalledMs);
        done(null, chunk);
      },
    });
    await pipeline(body, watch, createWriteStream(unfinished, { flags: isRest ? 'a' : 'w' }), {
      signal: stalled.signal,
    });
  } catch (error) {
    if (/ENOSPC|EDQUOT/.test(String((error as NodeJS.ErrnoException).code))) {
      throw new Problem(`磁盘满了，存不下 ${basename(file.url)}。请腾出空间再试一次`, {
        cause: error,
      });
    }
    const cause = error instanceof Error && error.cause ? `（${messageOf(error.cause)}）` : '';
    throw new Problem(
      `下载 ${basename(file.url)} 时断了：${stalled.signal.aborted ? '太久没有收到内容' : `${messageOf(error)}${cause}`}。已经下载的留着，再执行一次会接着下。连不上时，可以在别的电脑上下载好，放进一个目录，用 --files 指给它：${file.url}`,
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
  }
}
