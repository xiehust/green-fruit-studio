import { constants, type Stats } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import {
  type DecodedText,
  decodeText,
  MUSIC_FORMATS,
  MUSIC_LIMITS,
  VIDEO_IMPORT_FORMATS,
  VIDEO_IMPORT_LIMITS,
} from '@green-fruit/shared';
import { isForbidden, Problem } from '../problem.ts';

/**
 * 读主人电脑上的一个文件，只读。路径是 agent 给的，它可能理解错，也可能被小说里的话带偏，所以这里限制能读什么：
 *
 * - 文字只收 .txt 和 .md，解得开成文字；音乐和视频只收几种文件，开头要对得上。都要是普通文件，有大小上限。
 * - 隐藏的文件和目录、安装目录、系统目录、Mac 的资源库都不读，密钥多半在那里。
 * - 不跟着主人自己能建的链接走。系统建的（例如 Mac 的 /tmp）跟着，再照真的位置查一遍。
 * - 内容里像是有密钥的，不给它看。
 *
 * 同一个用户的 agent 本来就能用别的办法读文件，所以这些只防误读，不是隔离。
 */
export const NOVEL_MAX_BYTES = 50 * 1024 * 1024;
/** 笔记和剧本。 */
export const NOTES_MAX_BYTES = 2 * 1024 * 1024;

export interface OwnerFile extends DecodedText {
  /** 变了就要重新读。读的时候文件刚写过的为 null：同一刻又改一次，时间看不出来，所以下次总是重新读。 */
  stamp: string | null;
}

/** 改过这么久之后，再改一次的时间一定不同。 */
const SETTLED_MS = 1000;
/** 解不开的字最多占这么多。网上的小说常有几个坏字。 */
const TOLERANCE = 0.001;
const SYSTEM_DIRECTORIES = ['/etc', '/private/etc', '/proc', '/sys', '/dev', '/run/secrets'];
/** 常见的几种，认不全。 */
const SECRETS = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30}|github_pat_[A-Za-z0-9_]{30}|sk-[A-Za-z0-9_-]{24}|xox[abeoprs]-[A-Za-z0-9-]{10})/,
  // JWT。
  /\beyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10}/,
  // 带密码的地址。
  /\b[a-z][a-z0-9+]{1,20}:\/\/[^\s:/@]{1,100}:[^\s/@]{3,200}@/i,
  // DB_PASSWORD=……、aws_secret_access_key = ……。后面要有数字才算，不然“secretary: Margaret”也会拦下。
  /\b\w{0,40}(?:password|passwd|secret|token|api_?key|access_key)\w{0,40}["']?\s?[=:]\s?["']?(?=\S{0,60}\d)[A-Za-z0-9+/_.!@#$%^&*-]{8}/i,
];

const SAVE_AS: Record<string, string> = {
  '.docx': '请主人在 Word 里“另存为”纯文本（.txt），编码选 UTF-8；WPS 和“文本编辑”也可以',
  '.epub': '请主人用 Calibre 之类的程序转成 .txt，编码选 UTF-8',
};
SAVE_AS['.doc'] = SAVE_AS['.docx'] ?? '';
for (const extension of ['.mobi', '.azw3', '.pdf']) SAVE_AS[extension] = SAVE_AS['.epub'] ?? '';

/** installed 是安装目录，里面的不读。cached 是上次读到的，文件没有变就不再读一遍。 */
export function readOwnerFile<T extends OwnerFile>(
  path: string,
  { installed, maxBytes, cached }: { installed: string; maxBytes: number; cached?: T | undefined },
): Promise<T | OwnerFile> {
  const kind = { what: '小说', maxBytes, checkName: requireText };
  return withOwnerFile(path, installed, kind, async (file, real, info) => {
    const isSettled = Math.abs(Date.now() - info.mtimeMs) > SETTLED_MS;
    const stamp = isSettled ? [real, info.dev, info.ino, info.size, info.mtimeMs].join('|') : null;
    if (cached && stamp !== null && cached.stamp === stamp) return cached;
    const decoded = decodeText(await file.readFile(), TOLERANCE);
    if (!decoded) {
      throw new Problem('认不出这个文件的文字编码，或者它不是文字。请主人用 UTF-8 另存一份 .txt');
    }
    if (decoded.text.trim() === '') throw new Problem('这个文件是空的');
    if (SECRETS.some((one) => one.test(decoded.text))) {
      throw new Problem('这个文件里像是有密钥，没有读。请主人确认给的是不是小说');
    }
    return { ...decoded, stamp };
  });
}

const MUSIC_EXTENSIONS = ['.wav', '.mp3', '.m4a', '.flac'];
/** 音乐和视频只看开头这么多里有没有密钥。真的文件，后面都是声音和画面，存的时候别的内容也都去掉。 */
const MEDIA_CHECKED_BYTES = 64 * 1024;

/** 主人的一段音乐，要放进成片。能不能放、多长，由接口照网页上传的规矩核对，这里先挡掉明显不是的。 */
export function readOwnerMusic(
  path: string,
  installed: string,
): Promise<{ name: string; content: Buffer }> {
  const kind = { what: '音乐', maxBytes: MUSIC_LIMITS.maxBytes, checkName: requireMusic };
  return withOwnerFile(path, installed, kind, async (file, real) => {
    const content = await file.readFile();
    const start = content.subarray(0, MEDIA_CHECKED_BYTES).toString('latin1');
    // 依次是 WAV、FLAC、M4A、带信息的 MP3、直接开始的 MP3。
    if (!/^(?:RIFF.{4}WAVE|fLaC|.{4}ftyp|ID3|\xff[\xe0-\xff])/s.test(start)) {
      throw new Problem(`这个文件的内容不是 ${MUSIC_FORMATS} 的声音，没有读`);
    }
    if (SECRETS.some((one) => one.test(start))) {
      throw new Problem('这个文件里像是有密钥，没有读。请主人确认给的是不是音乐');
    }
    return { name: basename(real), content };
  });
}

const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm', '.mkv'];

/** 主人已经做好的一个视频，要导进镜头当候选。能不能用、有多长，由接口照网页上传的规矩核对，这里先挡掉明显不是的。 */
export function readOwnerVideo(
  path: string,
  installed: string,
): Promise<{ name: string; content: Buffer }> {
  const kind = { what: '视频', maxBytes: VIDEO_IMPORT_LIMITS.maxBytes, checkName: requireVideo };
  return withOwnerFile(path, installed, kind, async (file, real) => {
    const content = await file.readFile();
    const start = content.subarray(0, MEDIA_CHECKED_BYTES).toString('latin1');
    // MP4 和新的 MOV 写着 ftyp，老的 MOV 直接是别的几种；MKV 和 WebM 开头都是这四个字节。
    const isMatroska = content.subarray(0, 4).toString('hex') === '1a45dfa3';
    if (!isMatroska && !/^.{4}(?:ftyp|moov|mdat|wide|free|skip)/s.test(start)) {
      throw new Problem(`这个文件的内容不是 ${VIDEO_IMPORT_FORMATS} 的视频，没有读`);
    }
    if (SECRETS.some((one) => one.test(start))) {
      throw new Problem('这个文件里像是有密钥，没有读。请主人确认给的是不是视频');
    }
    return { name: basename(real), content };
  });
}

interface Kind {
  /** 写在说明里的名字。 */
  what: string;
  maxBytes: number;
  /** 扩展名不对时抛出，写明怎么办。 */
  checkName: (extension: string) => void;
}

/** 核对位置、打开、再核对打开的还是它，然后交给 read。 */
async function withOwnerFile<T>(
  path: string,
  installed: string,
  { what, maxBytes, checkName }: Kind,
  read: (file: FileHandle, real: string, info: Stats) => Promise<T>,
): Promise<T> {
  const wanted = resolveInput(path);
  checkName(extname(wanted).toLowerCase());
  // 安装目录自己可能是一个链接。
  const own = [installed, await realpath(installed).catch(() => installed)];
  refuseLocation(wanted, own, what);
  let file: FileHandle | null = null;
  try {
    await refuseLinks(wanted);
    const real = await realpath(wanted);
    refuseLocation(real, own, what);
    // 不是文件而会一直等的，打不开。
    file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    await refuseSwapped(real, info);
    if (!info.isFile())
      throw new Problem(`这不是一个文件。要给出${what}文件自己的路径，不是目录的`);
    if (info.size > maxBytes) {
      const most = Math.round(maxBytes / 1024 / 1024);
      throw new Problem(`这个文件有 ${Math.ceil(info.size / 1024 / 1024)} MB，最多读 ${most} MB`);
    }
    return await read(file, real, info);
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(explain(error));
  } finally {
    await file?.close();
  }
}

function resolveInput(path: string): string {
  const full = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
  if (full.includes('\0') || !isAbsolute(full)) {
    throw new Problem('path 要写完整的路径，以 / 开头');
  }
  return normalize(full);
}

function requireText(extension: string) {
  if (!['.txt', '.md', '.markdown'].includes(extension)) {
    const how = SAVE_AS[extension];
    throw new Problem(`只能读 .txt 和 .md 文件。${how ? `${how}，再把新文件的路径给你` : ''}`);
  }
}

function requireMusic(extension: string) {
  if (MUSIC_EXTENSIONS.includes(extension)) return;
  throw new Problem(`只能放 ${MUSIC_FORMATS} 的音乐。别的格式先转成其中一种`);
}

function requireVideo(extension: string) {
  if (VIDEO_EXTENSIONS.includes(extension)) return;
  throw new Problem(`只能导入 ${VIDEO_IMPORT_FORMATS} 的视频。别的格式先转成 MP4`);
}

/** Mac 的磁盘不分大小写，所以都不分。 */
const isInside = (path: string, directory: string) => {
  const rest = relative(directory.toLowerCase(), path.toLowerCase());
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

/** 查过之后，上面哪一层又被换成了链接：打开的就不是刚才查的那一个。 */
async function refuseSwapped(real: string, opened: { dev: number; ino: number }) {
  const now = await lstat(real);
  const isSame = now.dev === opened.dev && now.ino === opened.ino;
  if (isSame && (await realpath(real)) === real) return;
  throw new Problem('这个文件刚被换过，没有读。再试一次');
}

function refuseLocation(path: string, installed: readonly string[], what: string) {
  const isHidden = path.split(sep).some((part) => part.startsWith('.'));
  // 主人的 iCloud 云盘也在资源库里。
  const library = join(homedir(), 'Library');
  const isLibrary = isInside(path, library) && !isInside(path, join(library, 'Mobile Documents'));
  const isSystem = SYSTEM_DIRECTORIES.some((directory) => isInside(path, directory));
  if (isHidden || isLibrary || isSystem || installed.some((one) => isInside(path, one))) {
    const message = '这个位置不能读：隐藏的目录、系统的目录和 studio 自己的目录里可能有密钥';
    throw new Problem(`${message}。请主人把${what}放到平常的文件夹里，再把那里的路径给你`);
  }
}

/** 从上往下看每一层是不是链接。 */
async function refuseLinks(path: string): Promise<void> {
  const layers: string[] = [];
  for (let at = path; dirname(at) !== at; at = dirname(at)) layers.unshift(at);
  for (const layer of layers) {
    const info = await lstat(layer);
    if (info.isSymbolicLink() && info.uid !== 0) {
      throw new Problem(`${layer} 是一个链接，不跟着它走。请主人给出文件真正的位置`);
    }
  }
}

function explain(error: unknown): string {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT' || code === 'ENOTDIR')
    return '没有这个文件。和主人核对路径，一个字都不能差';
  if (isForbidden(error)) {
    return '没有权限读这个文件。在 Mac 上，请主人在“系统设置 → 隐私与安全性 → 文件和文件夹”里允许他正在用的终端，或者把文件复制到现在这个文件夹里';
  }
  if (code === 'ELOOP') return '这是一个链接，不跟着它走。请主人给出文件真正的位置';
  console.error('读不了主人的文件', error);
  return '这个文件读不了，可能正在被别的程序改。过一会儿再试一次';
}
