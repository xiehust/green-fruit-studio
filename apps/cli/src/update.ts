import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { checkBackupPlace, createBackup, removeOldBackups } from './backup.ts';
import { removeAll, requireSpace } from './copy.ts';
import { sha256Of } from './download.ts';
import { readIfExists, syncDirectory } from './files.ts';
import type { Home } from './home.ts';
import { readLocal } from './local-web.ts';
import {
  clearPending,
  finishSwap,
  freshPath,
  type PendingUpdate,
  type Program,
  readPending,
  stampOf,
  swapData,
  writePending,
} from './pending.ts';
import { isDiskFull, messageOf, Problem } from './problem.ts';
import { currentVersion, launcherOf, runProgram, thisProgram } from './programs.ts';
import { isNewer } from './releases.ts';
import {
  describeLater,
  describeSettled,
  hasLater,
  prepareIncoming,
  readLaterJobs,
} from './restore.ts';
import { needsSignIn } from './settings.ts';
import { type OnWait, start, stop, whileLocked } from './start.ts';
import type { State } from './state.ts';
import { currentPlatform } from './tools.ts';
import { uninterrupted } from './uninterrupted.ts';

const run = promisify(execFile);
type Say = (text: string) => void;

/** 核对压缩包，解开放进 programs。正在用的一份不受影响，所以可以在运行时做。返回新的是哪一版。 */
async function unpack(home: Home, archive: string, given: string | undefined): Promise<string> {
  if (!existsSync(archive)) throw new Problem(`找不到 ${archive}`);
  const written = given ?? readIfExists(`${archive}.sha256`)?.trim().split(/\s+/)[0];
  if (!written) {
    throw new Problem(
      `不知道 ${basename(archive)} 的校验值，不能确定它是完整的。请把同名的 .sha256 文件放在一起，或者用新的 install.sh 来更新`,
    );
  }
  if ((await sha256Of(archive)) !== written.toLowerCase()) {
    throw new Problem(
      `${archive} 的校验值不对，没有用它。可能没有下载完，请重新下载。现在的没有动过`,
    );
  }
  requireSpace(home.programs, 200 * 1024 ** 2, '放新的程序');
  const unfinished = join(home.programs, 'next.unfinished');
  await removeAll(unfinished);
  await mkdir(unfinished, { recursive: true, mode: 0o700 });
  try {
    await run('tar', ['-xf', archive, '-C', unfinished, '--strip-components', '1']);
    const release = JSON.parse(readIfExists(join(unfinished, 'release.json')) ?? 'null') as {
      version?: unknown;
      platform?: unknown;
    } | null;
    if (typeof release?.version !== 'string' || !/^\w[\w.-]*$/.test(release.version)) {
      throw new Problem(`${archive} 不是 studio 的安装包`);
    }
    if (release.platform !== currentPlatform()) {
      throw new Problem(`这个安装包是给 ${release.platform} 用的，这台机器是 ${currentPlatform()}`);
    }
    if (release.version === currentVersion(home)) return release.version;
    const target = join(home.programs, release.version);
    await removeAll(target);
    await rename(unfinished, target);
    syncDirectory(home.programs);
    return release.version;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(`解不开 ${archive}：${messageOf(error)}`, { cause: error });
  } finally {
    await removeAll(unfinished);
  }
}

/** 新的一版要用的 Node、PostgreSQL 和 FFmpeg 由它自己去准备。它写回自己用哪个 Node。 */
async function prepareProgram(
  home: Home,
  version: string,
  { files, yes }: { files: string | undefined; yes: boolean },
): Promise<Program> {
  const launcher = { root: join(home.programs, version), node: process.execPath };
  const prepared = await runProgram(home, launcher, [
    'tools',
    ...(files ? ['--files', files] : []),
    ...(yes ? ['--yes'] : []),
  ]);
  if (prepared.code !== 0) throw new Problem('新的一版要用的程序没有准备好，没有更新');
  const { code, output } = await runProgram(home, launcher, ['tools', '--node'], { capture: true });
  const node = output.trim();
  if (code !== 0 || !existsSync(join(home.root, node))) {
    throw new Problem(`新的一版执行不了，没有更新：${output.trim()}`);
  }
  return { version, node };
}

export interface UpdateOptions {
  archive: string;
  sha256?: string | undefined;
  files?: string | undefined;
  yes: boolean;
  /** 换成更旧的一版。没有写明就要单独问，--yes 不算同意。 */
  older?: boolean;
  confirm(question: string): Promise<boolean>;
  say?: Say;
  onWait?: OnWait | undefined;
}

/**
 * 更新：核对包 → 停 → 备份 → 换程序 → 升级数据库 → 检查网页 → 启动后台。哪一步不成都换回原来的程序和数据，再启
 * 动。
 *
 * 后台最后才启动。在它之前，新的一版什么都没有提交过，换回去时排队的照旧排队；它启动之后才出错的，照恢复备份
 * 处理，不自动再交。
 */
export async function update(
  home: Home,
  { archive, sha256, files, yes, older = false, confirm, say = console.log, onWait }: UpdateOptions,
): Promise<{ version: string; state: State | null; backup: string; isOlder: boolean } | null> {
  const from = thisProgram(home);
  say('核对安装包');
  const version = await unpack(home, archive, sha256);
  if (version === from.version) {
    say(`现在就是 ${version}，不用更新`);
    return null;
  }
  const isOlder = isNewer(from.version, version);
  if (isOlder && yes && !older) {
    await removeUnusedPrograms(home, [from.version]);
    throw new Problem(
      `这个安装包更旧：现在是 ${from.version}，它是 ${version}。没有换，什么都没有改。真的要换回旧的，加上 --older；要更新，执行 gfs update`,
    );
  }
  const to = await prepareProgram(home, version, { files, yes });
  await checkBackupPlace(home, { automatic: true }).catch((error) => {
    throw new Problem(`备份没有做成，没有更新：${messageOf(error)}`, { cause: error });
  });
  say(
    isOlder
      ? `这个安装包更旧。现在是 ${from.version}，要换回 ${version}，之后新加的功能就没有了。`
      : `从 ${from.version} 更新到 ${version}`,
  );
  const question = isOlder
    ? '真的要换回旧的一版吗？'
    : '要先停下，自动做一份备份，再换成新的，一般一两分钟。现在开始吗？';
  if (!(older && isOlder) && !(await confirm(question))) {
    await removeUnusedPrograms(home, [from.version]);
    throw new Problem('没有更新，什么都没有改');
  }

  const replaced = await uninterrupted(() => replace(home, { from, to, say, onWait }));
  return { ...replaced, isOlder };
}

async function replace(
  home: Home,
  {
    from,
    to,
    say,
    onWait,
  }: { from: Program; to: Program; say: Say; onWait: UpdateOptions['onWait'] },
) {
  const wasRunning = await stop(home, onWait ? { onWait } : {});
  let backup: string;
  try {
    say('做备份');
    backup = (await whileLocked(home, () => createBackup(home, { automatic: true }))).path;
  } catch (error) {
    if (wasRunning) await start(home);
    throw new Problem(`备份没有做成，没有更新：${messageOf(error)}`, { cause: error });
  }

  const pending: PendingUpdate = { kind: 'update', step: 'changing', from, to, backup };
  try {
    writePending(home, pending);
    say('换成新的程序，升级数据库，检查网页');
    await change(home, to);
    let state: State | null = null;
    if (wasRunning) {
      pending.step = 'starting';
      writePending(home, pending);
      say('启动');
      state = await start(home, { launcher: launcherOf(home, to) });
    }
    await clearPending(home);
    await tidy(home, [from.version, to.version]).catch((error) =>
      console.error('旧的备份和程序没有清理掉，不影响使用', messageOf(error)),
    );
    return { version: to.version, state, backup };
  } catch (error) {
    // 管理进程已经记下更新好了，就是新的一版已经用起来了，里面可能有新做的内容，不能再换回去。
    if (pending.step === 'starting' && !readPending(home)) {
      throw new Problem(
        `已经更新到 ${to.version}，能用，但是最后出了错：${messageOf(error)}。请执行 gfs status 看一下。更新之前的备份在 ${backup}`,
        { cause: error },
      );
    }
    say(`新的一版不能用，正在换回来：${messageOf(error)}`);
    const lines = await undo(home, pending);
    if (wasRunning) await start(home);
    throw new Problem(
      [
        `没有更新成，已经换回 ${from.version}${wasRunning ? '，正在运行' : ''}。原因：${messageOf(error)}`,
        ...lines,
      ].join('\n'),
      { cause: error },
    );
  }
}

/** 换程序，升级数据库，用新的一版打开网页看看，再停下。不启动后台。 */
async function change(home: Home, to: Program): Promise<void> {
  const launcher = launcherOf(home, to);
  const switched = await runProgram(home, launcher, ['switch'], { capture: true });
  if (switched.code !== 0 || currentVersion(home) !== to.version) {
    throw new Problem(`换不了程序：${switched.output.trim()}`);
  }
  const { port } = await start(home, { launcher, check: true });
  await checkWeb(home, port ?? 0);
  await stop(home);
}

/**
 * 网页打得开，里面引用的脚本都在。要登录的，没有登录读不到内容；不用登录的，用别的域名打开也读不到。
 */
async function checkWeb(home: Home, port: number): Promise<void> {
  const get = (path: string, host?: string) => readLocal(port, path, 30_000, host);
  const page = await get('/');
  const scripts = [...page.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((one) => one[1]);
  if (page.status !== 200 || scripts.length === 0) {
    throw new Problem(`打开网页时回答 ${page.status}，内容不对`);
  }
  for (const path of scripts) {
    const { status } = await get(path ?? '');
    if (status !== 200) throw new Problem(`网页里的 ${path} 打不开，回答 ${status}`);
  }
  const { status } = await get('/api/works', needsSignIn(home) ? undefined : 'studio.invalid');
  // 换回更旧的一版时，它不认得“不用登录”，回答的是要登录。
  if (status !== 401 && (needsSignIn(home) || status !== 403))
    throw new Problem(`应该读不到作品的时候，接口却回答 ${status}`);
}

/** 换回原来的程序和数据。可以重复做，做到一半断电也能接着做。返回要告诉主人的话。 */
async function undo(home: Home, pending: PendingUpdate): Promise<string[]> {
  const { step, from, backup } = pending;
  await stop(home);
  try {
    writePending(home, { ...pending, undoing: true });
  } catch (error) {
    // 磁盘满了也要换得回来。这时再断电，下次会先试一次新的一版。
    if (!isDiskFull(error)) throw error;
  }
  return whileLocked(home, async () => {
    const aside = freshPath(join(home.root, `data-failed-update-${stampOf()}`));
    const switchBack = async () => {
      const { code, output } = await runProgram(home, launcherOf(home, from), ['switch'], {
        capture: true,
      });
      if (code !== 0) throw new Problem(`换不回原来的程序：${output.trim()}`);
    };
    if (step === 'changing') {
      // 新的后台没有启动过，备份就是刚才的样子，直接挪回来。磁盘满了也做得成。
      await switchBack();
      await swapData(home, { aside, keepAside: false, from: backup });
      return [];
    }
    const { jobs, settled } = await prepareIncoming(home, backup, {
      settle: true,
      // 要给原来的程序用，不能升级成它不认识的。
      upgrade: false,
    });
    const later = await readLaterJobs(home, jobs, { holdsLock: true });
    await switchBack();
    await swapData(home, { aside, keepAside: true });
    return [
      ...(hasLater(later) ? [describeLater(later)] : []),
      ...describeSettled(settled),
      `更新后的那份数据留在 ${aside}，没有删`,
    ];
  });
}

/**
 * 上次做到一半、被断电之类打断的，先接着做完或者换回来。所有会改变状态的命令开始时都要先调用，调用的人已经排好
 * 队。
 */
export async function finishPending(home: Home, say: Say = console.log): Promise<void> {
  const pending = readPending(home);
  if (!pending) return;
  if (pending.kind === 'swap') {
    say('上次换数据时中断了，接着做完');
    await stop(home);
    await whileLocked(home, () => finishSwap(home, pending));
    return;
  }
  if (pending.step === 'starting' && !pending.undoing) {
    // 只差启动，多半是更新的命令自己被打断了，或者正好断电。新的能用，就当作更新好了。
    say(`上次更新到 ${pending.to.version} 时中断了，接着启动`);
    try {
      await start(home, { launcher: launcherOf(home, pending.to) });
      await clearPending(home);
      return;
    } catch (error) {
      if (!readPending(home)) throw error;
      say(`启动不了：${messageOf(error)}`);
    }
  }
  say(`上次更新到 ${pending.to.version} 时中断了，正在换回 ${pending.from.version}`);
  for (const line of await undo(home, pending)) say(line);
}

async function tidy(home: Home, keep: string[]): Promise<void> {
  await removeOldBackups(home);
  await removeUnusedPrograms(home, keep);
  await rm(home.downloads, { recursive: true, force: true });
}

/** 只留现在的和上一版。 */
async function removeUnusedPrograms(home: Home, keep: string[]): Promise<void> {
  const current = currentVersion(home);
  for (const name of readdirSync(home.programs)) {
    if (name === 'current' || name === current || keep.includes(name)) continue;
    await removeAll(join(home.programs, name));
  }
}
