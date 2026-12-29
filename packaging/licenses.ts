import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const TEXTS = join(import.meta.dirname, 'licenses');
const textOf = (license: string) => readFileSync(join(TEXTS, `${license}.txt`), 'utf8').trim();
/** 包里没有附原文时，用标准的那一份，前面写上作者。 */
const STANDARD: Record<string, string> = {
  MIT: 'MIT',
  ISC: 'ISC',
  'Apache-2.0': 'Apache-2.0',
  'LGPL-3.0-or-later': 'LGPL-3.0',
};

interface Manifest {
  name: string;
  version: string;
  license?: string;
  author?: string | { name: string };
  repository?: string | { url: string };
}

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

/** 不是从 npm 装的，而是把一部分内容或做法拿进来的，许可证和说明放在 docs/third-party。 */
function borrowed() {
  const directory = join(import.meta.dirname, '../docs/third-party');
  return readdirSync(directory).map((name) => {
    const read = (file: string) => readFileSync(join(directory, name, file), 'utf8').trim();
    return { title: name, text: `${name}\n\n${read('NOTICE')}\n\n${read('LICENSE')}` };
  });
}

const isLicense = (name: string) => /^(licen[sc]e|copying)/i.test(name);
const isNotice = (name: string) => /^notice/i.test(name);

/**
 * 把发出去的每个包的许可证放进一份文件。有一个说不清的就停下，不能悄悄漏掉。
 *
 * 界面里用到的已经在构建时写进网页的 licenses 目录；Node、PostgreSQL 和 FFmpeg 由用户从官方地址下载，不在
 * 包里。
 */
export function collectLicenses(modules: string): string {
  const parts = packagesIn(modules).map((path) => {
    const manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as Manifest;
    const names = readdirSync(path);
    const read = (name: string) => readFileSync(join(path, name), 'utf8').trim();
    const texts = names.filter(isLicense).map(read);
    if (texts.length === 0) {
      const standard = STANDARD[manifest.license ?? ''];
      if (!standard) throw new Error(`${path} 没有附许可证，也没有写明用哪一种`);
      const { author } = manifest;
      const owner = typeof author === 'string' ? author : author?.name;
      texts.push(`Copyright (c) ${owner ?? `the ${manifest.name} authors`}`, textOf(standard));
      // libvips 里还有很多别的库，各自的许可证和源码在哪里写在它的说明里。
      if (standard === 'LGPL-3.0') texts.push(read('README.md'), read('versions.json'));
    }
    const { repository } = manifest;
    const source = typeof repository === 'string' ? repository : repository?.url;
    return {
      title: `${manifest.name} ${manifest.version}`,
      text: [
        `${manifest.name} ${manifest.version}（${manifest.license ?? '见下文'}）`,
        source ?? '',
        '',
        [...texts, ...names.filter(isNotice).map(read)].join('\n\n'),
      ].join('\n'),
    };
  });
  const line = '='.repeat(80);
  return [
    'studio 里用到的第三方程序，以及它们的许可证。',
    '网页里用到的写在 apps/web/dist/licenses 里。sharp 使用 libvips，它是独立的文件，可以自己换掉：',
    'node_modules/@img/sharp-libvips-*/lib。',
    ...[...parts, ...borrowed()]
      .toSorted((a, b) => (a.title < b.title ? -1 : 1))
      .map((part) => `\n${line}\n${part.text}`),
    '',
  ].join('\n');
}
