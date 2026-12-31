import { execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { chmod, mkdir, rename, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { EAR_MODELS } from '@green-fruit/media/ear-models';
import yauzl from 'yauzl';
import { type Download, download, fileNameOf } from './download.ts';
import { type FfmpegPair, findOnPath, whatFfmpegLacks } from './ffmpeg.ts';
import { describeBytes } from './files.ts';
import type { Home } from './home.ts';
import { messageOf, Problem } from './problem.ts';
import tools from './tools.json' with { type: 'json' };

const run = promisify(execFile);

export type Tool = keyof typeof tools;
export type Platform = keyof (typeof tools)['node']['files'];
export const PLATFORMS = Object.keys(tools.node.files) as Platform[];

/** PostgreSQL 的大版本。数据库的文件只能用同一个大版本打开。 */
export const POSTGRES_MAJOR = tools.postgres.version.split('.')[0] ?? '';

export function currentPlatform(): Platform {
  const name = `${process.platform}-${process.arch}`;
  const found = PLATFORMS.find((one) => one === name);
  if (!found) throw new Problem(`这台机器是 ${name}，studio 只支持 Mac 和 Linux 的 arm64 与 x64`);
  return found;
}

export const directoryOf = (home: Home, tool: Tool) =>
  join(home.tools, `${tool}-${tools[tool].version}`);

/** 自己下载的，或者指向机器上已有的那一份。两种都在这个目录里，启动时只认它。 */
const ffmpegDirectory = (home: Home) => join(home.tools, 'ffmpeg');
export const ffmpegOf = (home: Home): FfmpegPair => ({
  ffmpeg: join(ffmpegDirectory(home), 'ffmpeg'),
  ffprobe: join(ffmpegDirectory(home), 'ffprobe'),
});

export interface EnsureOptions {
  platform?: Platform;
  offline?: string | undefined;
  say?: (text: string) => void;
}

/** 下载、核对、解开。先解到旁边，做好了才改成正式的名字，中途断了不会留下一半当成好的。 */
async function ensure(
  home: Home,
  tool: Tool,
  { platform = currentPlatform(), offline, say = console.log }: EnsureOptions,
  unpack: (paths: string[], directory: string) => Promise<void>,
): Promise<string> {
  const directory = directoryOf(home, tool);
  if (existsSync(directory)) return directory;
  const files: Download[] = tools[tool].files[platform];
  const paths: string[] = [];
  for (const file of files) paths.push(await download(file, home.downloads, { offline, say }));
  const unfinished = `${directory}.unfinished`;
  await rm(unfinished, { recursive: true, force: true });
  await mkdir(unfinished, { recursive: true, mode: 0o700 });
  try {
    await unpack(paths, unfinished);
  } catch (error) {
    await rm(unfinished, { recursive: true, force: true });
    throw new Problem(`解不开 ${files.map(fileNameOf).join('、')}：${messageOf(error)}`, {
      cause: error,
    });
  }
  await rename(unfinished, directory);
  for (const path of paths) await rm(path, { force: true });
  return directory;
}

/** 只留要用的。Mac 和 Linux 自带的 tar 都认这几个参数。 */
const untar = (archive: string, directory: string, strip: number, members: string[] = []) =>
  run('tar', ['-xf', archive, '-C', directory, '--strip-components', String(strip), ...members]);

export const ensureNode = (home: Home, options: EnsureOptions = {}) =>
  ensure(home, 'node', options, async ([archive = ''], directory) => {
    const top = basename(archive, '.tar.xz');
    await untar(archive, directory, 1, [`${top}/bin/node`, `${top}/LICENSE`]);
  });

export const ensurePostgres = (home: Home, options: EnsureOptions = {}) =>
  ensure(home, 'postgres', options, async ([archive = ''], directory) => {
    // 外面是一个 zip，里面才是真正的压缩包。
    const inner = join(directory, 'postgres.txz');
    await unzipOne(archive, /\.txz$/, inner);
    await untar(inner, directory, 0);
    await rm(inner);
  });

const ensureOwnFfmpeg = (home: Home, options: EnsureOptions) =>
  ensure(home, 'ffmpeg', options, async (archives, directory) => {
    for (const archive of archives) {
      if (archive.endsWith('.zip')) {
        const name = basename(archive, '.zip');
        await unzipOne(archive, new RegExp(`^${name}$`), join(directory, name));
        await chmod(join(directory, name), 0o700);
      } else {
        const top = basename(archive, '.tar.xz');
        const members = ['ffmpeg', 'ffprobe'].map((name) => `${top}/bin/${name}`);
        await untar(archive, directory, 2, members);
      }
    }
  });

/**
 * 机器上已有的能用就用它，不能用才下载。confirm 问要不要下载，返回 false 就停下。
 */
export async function ensureFfmpeg(
  home: Home,
  { confirm, ...options }: EnsureOptions & { confirm: (question: string) => Promise<boolean> },
): Promise<void> {
  const { say = console.log } = options;
  const present = ffmpegOf(home);
  if (existsSync(present.ffmpeg) && existsSync(present.ffprobe)) {
    if ((await whatFfmpegLacks(present)) === null) return;
  }
  const found = { ffmpeg: findOnPath('ffmpeg'), ffprobe: findOnPath('ffprobe') };
  if (found.ffmpeg && found.ffprobe) {
    const { ffmpeg, ffprobe } = found;
    const lack = await whatFfmpegLacks({ ffmpeg, ffprobe });
    if (lack === null) {
      say(`FFmpeg：用机器上已有的 ${ffmpeg}`);
      return pointTo(home, { ffmpeg, ffprobe });
    }
    say(`机器上的 ${ffmpeg} 不能用：${lack}`);
  }
  if (!existsSync(directoryOf(home, 'ffmpeg'))) {
    const files = tools.ffmpeg.files[options.platform ?? currentPlatform()];
    const bytes = files.reduce((sum, one) => sum + one.bytes, 0);
    const size = describeBytes(bytes);
    if (!(await confirm(`要另外下载一份 FFmpeg（${size}），只给 studio 用。可以吗？`))) {
      throw new Problem('没有能用的 FFmpeg，装不了。自己装好带 libx264 的 FFmpeg 之后再执行一次');
    }
  }
  const directory = await ensureOwnFfmpeg(home, options);
  const own = { ffmpeg: join(directory, 'ffmpeg'), ffprobe: join(directory, 'ffprobe') };
  const lack = await whatFfmpegLacks(own);
  if (lack !== null) throw new Problem(`下载来的 FFmpeg 在这台机器上不能用：${lack}`);
  await pointTo(home, own);
}

/** 下载来的三个文件，按 tools.json 里的先后，各叫什么名字。 */
const SPEECH_FILES = [EAR_MODELS.words, EAR_MODELS.tokens, EAR_MODELS.voice];
export const speechModelsOf = (home: Home) => directoryOf(home, 'speech');
/** 启动之后在旁边下载时放在这里。安装和更新时没有下完的也挪过来，因为 home.downloads 装好就删掉。 */
export const speechDownloadsOf = (home: Home) => join(home.tools, 'speech.downloading');

/**
 * 听写和认声音用的模型，核对重说的台词时用，见 ADR 0031。没有它别的都照常，所以没有下载成只说一声，返回 false，下次启动
 * 或者更新时再试。给了 offline 就是不想联网，里面没有的不去下载。
 *
 * 启动之后也会在旁边下载，更新的命令可能同时在下，所以 directory 要各用各的。没有下载完的留在里面，下次接着下。
 */
export async function ensureSpeechModels(
  home: Home,
  {
    offline,
    say = console.log,
    directory = home.downloads,
    signal,
    files = tools.speech.files[currentPlatform()],
  }: Pick<EnsureOptions, 'offline' | 'say'> & {
    directory?: string;
    /** 最多等多久。安装和更新时主人在等着，不能让可有可无的拖住。 */
    signal?: AbortSignal | undefined;
    files?: readonly Download[];
  } = {},
): Promise<boolean> {
  const target = speechModelsOf(home);
  if (existsSync(target)) return true;
  if (offline && !files.every((file) => existsSync(join(offline, fileNameOf(file))))) {
    say(`${offline} 里没有听写用的模型，先不下载，启动之后再下`);
    return false;
  }
  const own = `${target}.${process.pid}`;
  try {
    const paths: string[] = [];
    for (const file of files) paths.push(await download(file, directory, { offline, say, signal }));
    await rm(own, { recursive: true, force: true });
    await mkdir(own, { recursive: true, mode: 0o700 });
    for (const [index, path] of paths.entries()) {
      await rename(path, join(own, SPEECH_FILES[index] ?? fileNameOf(files[index] as Download)));
    }
    await rename(own, target);
    await rm(speechDownloadsOf(home), { recursive: true, force: true }).catch(() => {});
    return true;
  } catch (error) {
    await rm(own, { recursive: true, force: true }).catch(() => {});
    if (existsSync(target)) return true;
    // 挪不过去也没关系，只是启动之后从头下。
    if (directory === home.downloads) await keepSpeechDownloads(home, files).catch(() => {});
    say(
      `听写用的模型没有下载好：${messageOf(error).split('\n')[0]}。别的都不影响，下次启动或者更新时再试；没有它，照角色声音重说的台词要你自己听一遍`,
    );
    return false;
  }
}

/** 已经有了的不动：可能是还在运行的旧的一版正在往里面下。 */
async function keepSpeechDownloads(home: Home, files: readonly Download[]): Promise<void> {
  const kept = speechDownloadsOf(home);
  const made = files
    .flatMap((file) => [fileNameOf(file), `${fileNameOf(file)}.part`])
    .filter((name) => existsSync(join(home.downloads, name)));
  if (existsSync(kept) || made.length === 0) return;
  await mkdir(kept, { recursive: true, mode: 0o700 });
  for (const name of made) await rename(join(home.downloads, name), join(kept, name));
}

async function pointTo(home: Home, { ffmpeg, ffprobe }: FfmpegPair): Promise<void> {
  const directory = ffmpegDirectory(home);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const [name, target] of Object.entries({ ffmpeg, ffprobe })) {
    await rm(join(directory, name), { force: true });
    await symlink(target, join(directory, name));
  }
}

/** 从 zip 里取出唯一一个名字对得上的文件。 */
function unzipOne(archive: string, name: RegExp, target: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  yauzl.open(archive, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    let found = false;
    zip.on('error', reject);
    zip.on('end', () => {
      if (!found) reject(new Error(`里面没有 ${name.source}`));
    });
    zip.on('entry', (entry: yauzl.Entry) => {
      if (!name.test(entry.fileName)) return zip.readEntry();
      found = true;
      zip.openReadStream(entry, (problem, stream: Readable) => {
        if (problem) return reject(problem);
        mkdirSync(dirname(target), { recursive: true });
        pipeline(stream, createWriteStream(target, { mode: 0o600 })).then(resolve, reject);
      });
    });
    zip.readEntry();
  });
  return promise;
}
