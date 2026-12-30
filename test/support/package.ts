import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { download, fileNameOf } from '../../apps/cli/src/download.ts';
import tools from '../../apps/cli/src/tools.json' with { type: 'json' };
import { currentPlatform } from '../../apps/cli/src/tools.ts';

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, '../..');

/** 打一份这种系统用的包，和 npm run package 一样。web 是构建好的网页，几份可以共用。tag 是发布用的标签。 */
export async function buildPackage(out: string, version: string, web: string, tag?: string) {
  await run(
    process.execPath,
    [
      ...['packaging/package.ts', '--web', web, '--out', out, '--version', version],
      ...(tag ? ['--tag', tag] : []),
    ],
    { cwd: ROOT, maxBuffer: 50 * 1024 * 1024 },
  );
  return {
    installer: join(out, 'install.sh'),
    archive: join(out, `green-fruit-studio-${version}-${currentPlatform()}.tar.xz`),
  };
}

/** 构建网页，放在别处：apps/web/dist 可能正在被用着。各写各的，所以和别的构建同时进行也不要紧。 */
export async function buildWeb(out: string): Promise<string> {
  await run('npx', ['vite', 'build', 'apps/web', '--outDir', out, '--bypass-lock'], {
    cwd: ROOT,
    maxBuffer: 50 * 1024 * 1024,
  });
  return out;
}

/**
 * Node 和 PostgreSQL 的压缩包，只下载一次，`npm ci` 会清掉。安装时用 --files 指给它。几个测试文件会同时
 * 来要，没下载完的不能写在一起，所以各自下载到自己的目录，下好了再放进来。GitHub 上由 ci.yml 缓存这个目录。
 */
export async function downloadedFiles(
  wanted: readonly ('node' | 'postgres')[] = ['node', 'postgres'],
): Promise<string> {
  const directory = join(ROOT, 'node_modules/.cache/green-fruit/files');
  await mkdir(directory, { recursive: true });
  for (const tool of wanted) {
    for (const file of tools[tool].files[currentPlatform()]) {
      if (existsSync(join(directory, fileNameOf(file)))) continue;
      const own = await mkdtemp(`${directory}-`);
      try {
        await rename(
          await download(file, own, { say: () => {} }),
          join(directory, fileNameOf(file)),
        );
      } finally {
        await rm(own, { recursive: true });
      }
    }
  }
  return directory;
}
