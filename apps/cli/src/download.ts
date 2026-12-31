import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describeBytes } from './files.ts';
import { isDiskFull, messageOf, Problem } from './problem.ts';

export interface Download {
  url: string;
  /** 官方的连不上、太慢或者说太忙时，依次换这几个下载。文件名和内容都一样，照样核对校验值。 */
  mirrors?: string[];
  sha256: string;
  bytes: number;
}

/** 这么久没有收到新内容，就当作断了。 */
const STALLED_MS = 60_000;
/** 后面还有地址可以换时，这段时间平均每秒不到这么多，也不等了。 */
const SLOW_BYTES_PER_SECOND = 20_000;

/** 这个地址下载不了，可以换下一个，message 只写为什么。磁盘满了之类的换了也没用，不算。 */
class SourceError extends Error {}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export const fileNameOf = ({ url }: Pick<Download, 'url'>) => basename(new URL(url).pathname);

/**
 * 下载一个文件到 directory，核对校验值之后才用这个名字，所以有这个名字的一定是完整的、对的。没有下载完的
 * 留在 .part 里，换一个地址或者下次再来时接着下。offline 里有同名的就用它，照样核对。
 */
export async function download(
  file: Download,
  directory: string,
  {
    offline,
    say = console.log,
    stalledMs = STALLED_MS,
    signal,
  }: {
    offline?: string | undefined;
    say?: (text: string) => void;
    stalledMs?: number;
    /** 到时间就不等了，例如不是非要不可的。已经下载的留着。 */
    signal?: AbortSignal | undefined;
  } = {},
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
    if (await keepIfRight(unfinished, path, file)) return path;
    throw new Problem(`${given} 的校验值不对，没有用它`);
  }
  say(`下载 ${name}（${describeBytes(file.bytes)}）`);
  const sources = [file.url, ...(file.mirrors ?? [])];
  let why = '';
  for (const [index, url] of sources.entries()) {
    const isLast = index === sources.length - 1;
    if (index > 0) say(`换一个地址下载：${new URL(url).host}（前一个${why}）`);
    try {
      const minimumBytes = isLast ? 1 : (SLOW_BYTES_PER_SECOND * stalledMs) / 1000;
      const options = { stalledMs, minimumBytes, signal };
      // 接着下的，前面那一段可能是坏的，所以不对时从头再来一次。
      const isResumed = (await sizeOf(unfinished)) > 0;
      await fetchRest(url, file, unfinished, options);
      if (await keepIfRight(unfinished, path, file)) return path;
      if (isResumed) {
        await fetchRest(url, file, unfinished, options);
        if (await keepIfRight(unfinished, path, file)) return path;
      }
      throw new SourceError('内容不对，已经删掉');
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      why = error.message;
      if (!isLast) continue;
      // 前面几个地址给的可能不对、已经删掉，所以看现在还在不在。
      const again =
        (await sizeOf(unfinished)) > 0
          ? '已经下载的留着，再执行一次会接着下'
          : '再执行一次会重新下载';
      throw new Problem(
        `下载 ${name} 没有成功：${why}。${again}。一直不行时，可以在别的电脑上下载好，放进一个目录，用 --files 指给它：${sources.join('\n或者 ')}`,
        { cause: error.cause },
      );
    }
  }
  throw new Error('没有下载的地址');
}

/** 内容对就改成正式的名字，不对就删掉。 */
async function keepIfRight(unfinished: string, path: string, { sha256 }: Download) {
  const isRight = (await sha256Of(unfinished)) === sha256;
  await (isRight ? rename(unfinished, path) : rm(unfinished));
  return isRight;
}

const sizeOf = (path: string) =>
  stat(path).then(
    ({ size }) => size,
    () => 0,
  );

/** 每过 stalledMs 看一次，收到的不到 minimumBytes 就停下。 */
async function fetchRest(
  url: string,
  file: Download,
  unfinished: string,
  {
    stalledMs,
    minimumBytes,
    signal,
  }: { stalledMs: number; minimumBytes: number; signal: AbortSignal | undefined },
): Promise<void> {
  const had = await sizeOf(unfinished);
  // 上次可能已经下完，只是还没有核对。多出来的一定是坏的，从头来。
  if (had === file.bytes) return;
  const from = had < file.bytes ? had : 0;
  if (signal?.aborted) throw new SourceError('等得太久，先不等了');
  const stalled = new AbortController();
  const stopped = signal ? AbortSignal.any([stalled.signal, signal]) : stalled.signal;
  let received = 0;
  const timer = setInterval(() => {
    if (received < minimumBytes) stalled.abort();
    received = 0;
  }, stalledMs);
  try {
    const response = await fetch(url, {
      signal: stopped,
      headers: from > 0 ? { range: `bytes=${from}-` } : {},
    });
    if (!response.ok || !response.body) throw new Error(`网站回答 ${response.status}`);
    // 有的网站不支持接着下载，会从头给。
    const isRest = response.status === 206;
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    const watch = new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        done(null, chunk);
      },
    });
    await pipeline(body, watch, createWriteStream(unfinished, { flags: isRest ? 'a' : 'w' }), {
      signal: stopped,
    });
  } catch (error) {
    if (isDiskFull(error)) {
      throw new Problem(`磁盘满了，存不下 ${basename(url)}。请腾出空间再试一次`, {
        cause: error,
      });
    }
    const cause = error instanceof Error && error.cause ? `（${messageOf(error.cause)}）` : '';
    const slow = minimumBytes > 1 ? '太慢，或者太久没有收到内容' : '太久没有收到内容';
    if (signal?.aborted) throw new SourceError('等得太久，先不等了', { cause: error });
    throw new SourceError(stalled.signal.aborted ? slow : `${messageOf(error)}${cause}`, {
      cause: error,
    });
  } finally {
    clearInterval(timer);
  }
}
