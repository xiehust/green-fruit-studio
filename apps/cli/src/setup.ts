import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { migrateToLatest } from '@green-fruit/db';
import { ensureAccount, refuseLeftovers, withKysely } from './accounts.ts';
import { replaceFile } from './files.ts';
import { type Home, PROGRAM_ROOT } from './home.ts';
import { lockStudio } from './lock.ts';
import { checkSocketPath, createCluster, withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { ensureSecrets, OPTIONS_TEMPLATE } from './settings.ts';
import { ensureFfmpeg, ensureNode, ensurePostgres } from './tools.ts';

export interface SetupOptions {
  /** 已经下载好的文件放在哪里，有就不用联网。 */
  files?: string | undefined;
  /** 不用一个个问。 */
  yes: boolean;
  username?: string | undefined;
}

export async function askYes(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(`${question}[y/N] `);
  terminal.close();
  return /^y/i.test(answer.trim());
}

export function refuseRoot(uid = process.getuid?.()): void {
  if (uid !== 0) return;
  throw new Problem(
    '请不要用 root 或 sudo 执行。数据库程序不允许用 root 运行，而且 studio 只要放在自己的家目录里，不需要管理员权限。请换成平时用的账号',
  );
}

/**
 * 目录是空的、还没有，或者本来就是我们建的，才往里面放东西。
 */
export function claimHome(home: Home): void {
  checkSocketPath(home);
  if (existsSync(home.root) && !existsSync(home.marker) && readdirSync(home.root).length > 0) {
    throw new Problem(
      `${home.root} 里已经有别的东西，不像是 studio 的。请换一个目录，例如 export GREEN_FRUIT_HOME="$HOME/green-fruit"`,
    );
  }
  mkdirSync(home.root, { recursive: true });
  // 里面有作品和密钥，别的用户不能看。
  chmodSync(home.root, 0o700);
  writeFileSync(home.marker, '这个目录是 studio 建的。data 里是你的作品和密钥，不要删。\n');
}

/**
 * 装好要用的程序，建好数据库和第一个账号。每一步都先看是不是已经做好了，所以中途停下之后再执行一次会接着
 * 做，缺了什么时也用它补。
 */
export async function setUp(home: Home, { files, yes, username }: SetupOptions): Promise<void> {
  refuseRoot();
  claimHome(home);
  const lock = lockStudio(home);
  if (!lock) throw new Problem('studio 正在运行。请先执行 gfs stop');
  try {
    await refuseLeftovers(home);
    // 装好的程序用自己的一份 Node；直接从仓库运行时，用的就是现在这个。
    if (isPackaged(home)) await ensureNode(home, { offline: files });
    await ensurePostgres(home, { offline: files });
    await ensureFfmpeg(home, {
      offline: files,
      confirm: async (question) => yes || askYes(question),
    });
    mkdirSync(home.data, { recursive: true, mode: 0o700 });
    ensureSecrets(home);
    if (!existsSync(home.options)) replaceFile(home.options, OPTIONS_TEMPLATE);
    mkdirSync(home.media, { recursive: true, mode: 0o700 });
    if (!existsSync(home.database)) console.log('建数据库');
    await createCluster(home);
    await withPostgres(home, {}, (config) =>
      withKysely(config, async (db) => {
        await migrateToLatest(db);
        await ensureAccount(db, username);
      }),
    );
    if (isPackaged(home)) await switchToThisProgram(home);
    await rm(home.downloads, { recursive: true, force: true });
    // install.sh 用它记着正在安装，免得两个窗口同时装。
    await rm(join(home.root, 'installing'), { recursive: true, force: true });
  } finally {
    lock.release();
  }
}

/** 是不是装在 programs 里的那一份。 */
export const isPackaged = (home: Home) => dirname(PROGRAM_ROOT) === home.programs;

export const commandOf = (home: Home) => join(home.root, 'bin/gfs');

/** 让 gfs 命令用正在运行的这一份程序。链接是整个换掉的，不会有一刻指向不存在的地方。 */
export async function switchToThisProgram(home: Home): Promise<void> {
  const current = join(home.programs, 'current');
  const next = `${current}.next`;
  await rm(next, { force: true });
  symlinkSync(basename(PROGRAM_ROOT), next);
  await rename(next, current);
  mkdirSync(join(home.root, 'bin'), { recursive: true, mode: 0o700 });
  const command = commandOf(home);
  const node = relative(home.root, process.execPath);
  replaceFile(command, commandScript(node));
  chmodSync(command, 0o700);
}

/** gfs 命令：找到自己在哪个目录，用那里的 Node 执行那里的程序，不看系统里装了什么。 */
const commandScript = (node: string) => `#!/bin/sh
# 由 studio 的安装程序生成，更新时会重写。
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
home=$(CDPATH='' cd -- "$(dirname -- "$self")/.." && pwd -P) || exit 1
unset NODE_OPTIONS NODE_PATH
export NODE_USE_ENV_PROXY=1
GREEN_FRUIT_HOME=$home exec "$home/${node}" "$home/programs/current/apps/cli/src/main.ts" "$@"
`;
