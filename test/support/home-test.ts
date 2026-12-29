import { existsSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test as base, expect } from 'vitest';
import { type Home, homeAt } from '../../apps/cli/src/home.ts';
import { readSettings, saveSettings } from '../../apps/cli/src/settings.ts';
import { bundledPostgres } from './bundled.ts';
import { gfs, gfsOk, kill, processesOf } from './gfs.ts';
import { PASSWORD } from './password.ts';
import { freePort } from './ports.ts';

async function newParent(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'gf-'));
}

/** 一个还没有装过的目录。tools 里已经有 PostgreSQL，不用下载。 */
async function prepareHome(root: string): Promise<Home> {
  const home = homeAt(root);
  await mkdir(home.tools, { recursive: true });
  const postgres = await bundledPostgres();
  await symlink(postgres, join(home.tools, basename(postgres)));
  await writeFile(home.marker, '');
  return home;
}

async function removeParent(parent: string): Promise<string[]> {
  const left: string[] = [];
  for (const name of readdirSync(parent)) {
    const root = join(parent, name);
    if (processesOf(root).length > 0 && existsSync(homeAt(root).secrets)) await gfs(root, ['stop']);
    for (const { pid, command } of processesOf(root)) {
      left.push(command);
      kill(pid);
    }
  }
  await rm(parent, { recursive: true, force: true, maxRetries: 5 });
  return left;
}

interface Fixtures {
  /** 装好的一份，端口随机，账号是 owner。每个测试文件只装一次，之后都是复制的。 */
  installedHome: (name?: string) => Promise<Home>;
  /** 还没有装过的，只有 PostgreSQL 的程序。 */
  emptyHome: (name?: string) => Promise<Home>;
  template: string;
}

/** 用例之间可以同时跑。每个用例之后都要停好，一个进程也不剩。 */
export const test = base.extend<Fixtures>({
  template: [
    // biome-ignore lint/correctness/noEmptyPattern: Vitest 要求第一个参数写成解构。
    async ({}, use) => {
      const parent = await newParent();
      const { root } = await prepareHome(join(parent, 't'));
      await gfsOk(root, ['setup', '--username', 'owner'], { input: `${PASSWORD}\n` });
      await use(root);
      await removeParent(parent);
    },
    { scope: 'file' },
  ],
  // biome-ignore lint/correctness/noEmptyPattern: 同上。
  emptyHome: async ({}, use) => {
    const parents: string[] = [];
    await use(async (name = 'home') => {
      const parent = await newParent();
      parents.push(parent);
      return prepareHome(join(parent, name));
    });
    for (const parent of parents) expect(await removeParent(parent), '还有进程').toEqual([]);
  },
  installedHome: async ({ template }, use) => {
    const parents: string[] = [];
    await use(async (name = 'home') => {
      const parent = await newParent();
      parents.push(parent);
      const home = homeAt(join(parent, name));
      await cp(template, home.root, { recursive: true, verbatimSymlinks: true });
      saveSettings(home, { ...readSettings(home), port: await freePort() });
      return home;
    });
    for (const parent of parents) expect(await removeParent(parent), '还有进程').toEqual([]);
  },
});
