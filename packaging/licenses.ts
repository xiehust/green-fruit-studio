import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import tools from '../apps/cli/src/tools.json' with { type: 'json' };
import type { Platform } from '../apps/cli/src/tools.ts';
import sources from './licenses/sources.json' with { type: 'json' };

interface Source {
  license: string;
  /** packaging/licenses 里的原文。LGPL 的几个库共用一份，写在 sharp-libvips 那一项里。 */
  texts: string[];
  from: string;
  note?: string;
  os?: string;
}

interface Manifest {
  name: string;
  version: string;
  license?: string;
  repository?: string | { url: string };
}

const TEXTS = join(import.meta.dirname, 'licenses');
const LIBVIPS = '@img/sharp-libvips-';
const readText = (name: string) => readFileSync(join(TEXTS, name), 'utf8').trimEnd();
const isLicense = (name: string) => /^(licen[sc]e|copying)/i.test(name);
const isNotice = (name: string) => /^notice/i.test(name);

/** node_modules 里的每一个包，不包括我们自己的。同一个包装了几个版本时都算。 */
function packagesIn(modules: string): string[] {
  return readdirSync(modules, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || entry.name.startsWith('.')) return [];
    const path = join(modules, entry.name);
    if (entry.name.startsWith('@')) return packagesIn(path);
    const nested = join(path, 'node_modules');
    return [path, ...(existsSync(nested) ? packagesIn(nested) : [])];
  });
}

/** 包里没有附原文的，用我们从它的源码里找来的那一份。没有找过的就停下，不拿标准的写法代替。 */
function foundFor({ name, license }: Manifest): Source {
  const found = Object.entries<Source>(sources.npm).find(([pattern]) =>
    pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
  )?.[1];
  if (!found) {
    throw new Error(`${name} 没有附许可证原文，要从它的源码里找来，写进 packaging/licenses`);
  }
  if (found.license !== license) {
    throw new Error(`${name} 的许可证从 ${found.license} 变成了 ${license}，要重新核对`);
  }
  return found;
}

/** 编进 libvips 那一个文件里的每个库。名单要和它自己写的一样，多了少了都停下。 */
function insideLibvips(path: string): string[] {
  const versions = JSON.parse(readFileSync(join(path, 'versions.json'), 'utf8')) as Record<
    string,
    string
  >;
  const known: Record<string, Source> = sources.libvips;
  const names = Object.keys(versions).toSorted();
  if (names.join() !== Object.keys(known).toSorted().join()) {
    throw new Error(
      `libvips 里的库变了，要重新核对 packaging/licenses：现在是 ${names.join('、')}`,
    );
  }
  return [
    'libvips 是独立的文件，可以自己换掉：node_modules/@img/sharp-libvips-*/lib。上面的 LGPL 3 和 GPL 3',
    '也用于下面写着 LGPL 3 的库。每个库的源码在它写明的地址，怎样编成这个文件见',
    'https://github.com/lovell/sharp-libvips。',
    ...names.map((name) => describe(`${name} ${versions[name]}`, known[name] as Source)),
  ];
}

/** 装的时候从别处下载的，不在包里，也写明用了什么。 */
function downloaded(platform: Platform) {
  const system = platform.split('-')[0];
  const postgres = Object.entries<Source>(sources.postgres).filter(
    ([, { os }]) => !os || os === system,
  );
  return [
    {
      title: '安装时下载的 PostgreSQL',
      text: [
        `安装时下载的 PostgreSQL ${tools.postgres.version}，和它带着的库`,
        '由 zonky 编译：https://github.com/zonkyio/embedded-postgres-binaries',
        ...postgres.map(([name, source]) => describe(name, source)),
      ].join('\n'),
    },
    {
      title: '安装时下载的 Node.js',
      text: [
        `安装时下载的 Node.js ${tools.node.version}（MIT 等）`,
        'https://github.com/nodejs/node',
        '',
        '完整的许可证是它自己目录里的 LICENSE，在安装目录的 tools 下面。',
      ].join('\n'),
    },
    {
      title: '安装时下载的 FFmpeg',
      text: [
        `安装时下载的 FFmpeg ${tools.ffmpeg.version}（GPL 3）`,
        '只在机器上没有合适的 FFmpeg 时下载。studio 另起一个进程使用它，没有把它编进来。',
        'Linux 的程序、源码和编译方法：https://github.com/FFmpeg-Builds/FFmpeg-Builds',
        'Mac 的程序、源码和编译方法：https://ffmpeg.martin-riedl.de',
        'GPL 3 的全文见 sharp-libvips 那一项。',
      ].join('\n'),
    },
    {
      title: '安装时下载的听写和认声音的模型',
      text: [
        '安装时下载的两个模型，核对重说的台词时用，在这台电脑上算',
        ...Object.entries<Source>(sources.speech).map(([name, source]) => describe(name, source)),
      ].join('\n'),
    },
  ];
}

function describe(name: string, { license, texts, from, note }: Source): string {
  const heading = [`\n${'-'.repeat(80)}`, `${name}（${license}）`, from, ...(note ? [note] : [])];
  return [...heading, ...texts.map((text) => `\n${readText(text)}`)].join('\n');
}

/** 不是从 npm 装的，而是把一部分内容或做法拿进来的，许可证和说明放在 docs/third-party。 */
function borrowed() {
  const directory = join(import.meta.dirname, '../docs/third-party');
  return readdirSync(directory).map((name) => {
    const read = (file: string) => readFileSync(join(directory, name, file), 'utf8').trim();
    return { title: name, text: `${name}\n\n${read('NOTICE')}\n\n${read('LICENSE')}` };
  });
}

function describePackage(path: string) {
  const manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as Manifest;
  const names = readdirSync(path);
  const read = (name: string) => readFileSync(join(path, name), 'utf8').trim();
  const own = names.filter(isLicense).map(read);
  const texts = own.length > 0 ? own : foundFor(manifest).texts.map(readText);
  if (manifest.name.startsWith(LIBVIPS)) texts.push(...insideLibvips(path));
  const { repository } = manifest;
  return {
    title: `${manifest.name} ${manifest.version}`,
    text: [
      `${manifest.name} ${manifest.version}（${manifest.license ?? '见下文'}）`,
      (typeof repository === 'string' ? repository : repository?.url) ?? '',
      '',
      [...texts, ...names.filter(isNotice).map(read)].join('\n\n'),
    ].join('\n'),
  };
}

/**
 * 把发出去的每个包的许可证放进一份文件。有一个说不清的就停下，不能悄悄漏掉。
 *
 * 界面里用到的已经在构建时写进网页的 licenses 目录。
 */
export function collectLicenses(modules: string, platform: Platform): string {
  const line = '='.repeat(80);
  const parts = [...packagesIn(modules).map(describePackage), ...borrowed()].toSorted((a, b) =>
    a.title < b.title ? -1 : 1,
  );
  return [
    'studio 里用到的第三方程序，以及它们的许可证。',
    '网页里用到的写在 apps/web/dist/licenses 里。',
    ...[...parts, ...downloaded(platform)].map(({ text }) => `\n${line}\n${text}`),
    '',
  ].join('\n');
}
