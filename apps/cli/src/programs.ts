import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readlinkSync, symlinkSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { replaceFile, syncDirectory } from './files.ts';
import { type Home, PROGRAM_ROOT } from './home.ts';
import type { Program } from './pending.ts';
import { passedEnv } from './settings.ts';
import type { Launcher } from './start.ts';
import { directoryOf } from './tools.ts';

/** 是不是装在 programs 里的那一份。直接从仓库运行时不是。 */
export const isPackaged = (home: Home) => dirname(PROGRAM_ROOT) === home.programs;

export const commandOf = (home: Home) => join(home.root, 'bin/gfs');
const currentLink = (home: Home) => join(home.programs, 'current');

/** 现在 gfs 命令用的是哪一版。还没有装好时是 null。 */
export function currentVersion(home: Home): string | null {
  return existsSync(currentLink(home)) ? readlinkSync(currentLink(home)) : null;
}

/** 正在执行的这一份。它自己要用的 Node 写在它的 tools.json 里。 */
export const thisProgram = (home: Home): Program => ({
  version: basename(PROGRAM_ROOT),
  node: relative(home.root, join(directoryOf(home, 'node'), 'bin/node')),
});

export const launcherOf = (home: Home, { version, node }: Program): Launcher => ({
  root: join(home.programs, version),
  node: join(home.root, node),
});

/** 让 gfs 命令用正在运行的这一份程序。链接是整个换掉的，不会有一刻指向不存在的地方。 */
export async function switchToThisProgram(home: Home): Promise<void> {
  mkdirSync(join(home.root, 'bin'), { recursive: true, mode: 0o700 });
  const next = `${currentLink(home)}.next`;
  await rm(next, { force: true });
  symlinkSync(basename(PROGRAM_ROOT), next);
  await rename(next, currentLink(home));
  syncDirectory(home.programs);
  replaceFile(commandOf(home), commandScript(thisProgram(home).node));
  chmodSync(commandOf(home), 0o700);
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
export GREEN_FRUIT_HOME="$home"
source=$home/programs/current/apps/cli/src
set -- "$home/${node}" "$source/main.ts" "$@"
# 旧的一版里没有它。
if [ "$3" = mcp ] && [ -f "$source/mcp.sh" ]; then exec sh "$source/mcp.sh" "$@"; fi
exec "$@"
`;

/** 用某一份程序执行一条命令，等它结束。capture：返回它写出来的内容，不显示。 */
export async function runProgram(
  home: Home,
  { root, node }: Launcher,
  args: string[],
  { capture = false } = {},
): Promise<{ code: number; output: string }> {
  const child = spawn(node, [join(root, 'apps/cli/src/main.ts'), ...args], {
    cwd: root,
    env: { ...passedEnv(), NODE_USE_ENV_PROXY: '1', ...proxyEnv(), GREEN_FRUIT_HOME: home.root },
    stdio: ['inherit', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
  }
  const [code] = (await once(child, 'close')) as [number | null];
  return { code: code ?? 1, output };
}

/** 下载要经过代理的，把代理也传过去。 */
const proxyEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(https?|no)_proxy$/i.test(name)),
  );
