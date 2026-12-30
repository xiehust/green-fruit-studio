import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type ParseArgsConfig, parseArgs } from 'node:util';
import { changePassword } from './accounts.ts';
import { checkBackupPlace, createBackup, describeBackup, listBackups } from './backup.ts';
import { download } from './download.ts';
import { describeBytes } from './files.ts';
import { type Home, homeFromEnv } from './home.ts';
import { describeImported, importFrom } from './import.ts';
import { withOperation } from './lock.ts';
import { logNamesOf, showLogs } from './logs.ts';
import { readPending } from './pending.ts';
import { isAborted, isDiskFull, isForbidden, messageOf, Problem } from './problem.ts';
import {
  commandOf,
  currentVersion,
  isPackaged,
  switchToThisProgram,
  thisProgram,
} from './programs.ts';
import { isNewer, packageFor, readLatest } from './releases.ts';
import {
  backupPathOf,
  describeAside,
  discardIncoming,
  isAside,
  listAsides,
  restore,
  restoreAside,
} from './restore.ts';
import { needsSignIn } from './settings.ts';
import { askYes, claimHome, ensureTools, refuseRoot, setUp } from './setup.ts';
import {
  describeSignIn,
  hintAfterOlder,
  hintAfterUpdate,
  hintWhilePreparing,
  switchSignIn,
  WHO_CAN_USE,
} from './sign-in.ts';
import { describeAddress } from './ssh.ts';
import { requireInstalled, start, stop, whileStopped } from './start.ts';
import type { State } from './state.ts';
import { reportStatus, warnAboutDisk } from './status.ts';
import { supervise } from './supervisor.ts';
import { currentPlatform } from './tools.ts';
import { uninterrupted } from './uninterrupted.ts';
import { finishPending, update } from './update.ts';
import { programVersion } from './version.ts';

const HELP = `用法：gfs 命令

  start      启动，已经在运行时只告诉你网址。--port 4200 可以换端口
  stop       停下，全部停好才返回
  status     看有没有在运行，网址是什么，有没有问题
  logs       看日志。logs api 只看一个，-f 一直显示新的
  login      网页要不要登录。login off 改成不用登录，login on 改成要登录，
             不写就看现在是哪种
  password   重设登录密码。有几个账号时写上用户名
  backup     做一份备份。后面可以写放在哪个目录
  restore    恢复一份备份，后面写它的目录。不写就列出有哪些
  update     更新到 GitHub 上最新的一版。--check 只看有没有新的；也可以在后面
             写已经下载好的安装包
  import     从 Docker 版搬过来，后面写旧的代码目录。要在还没有作品时用。
             少了文件也照样搬：--ignore-missing
  setup      检查要用的程序，缺了就补上
  mcp        接上 Claude Code 和 Codex，由插件启动，不用自己执行
  version    看版本`;

async function main(args: string[]): Promise<number> {
  const [command = 'help', ...rest] = args;
  const home = homeFromEnv();
  const options = <const T extends NonNullable<ParseArgsConfig['options']>>(allowed: T) => {
    try {
      return parseArgs({ args: rest, options: allowed, allowPositionals: true });
    } catch (error) {
      throw new Problem(`${messageOf(error)}\n\n${HELP}`);
    }
  };
  switch (command) {
    case 'start': {
      const { values } = options({ port: { type: 'string' } });
      const port = values.port === undefined ? undefined : Number(values.port);
      if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65_535)) {
        throw new Problem('端口要写 1024 到 65535 之间的整数');
      }
      refuseRoot();
      requireInstalled(home);
      const state = await operate(home, '启动', () => start(home, { port, ...WAITING }));
      showAddress(state);
      for (const line of warnAboutDisk(home)) console.log(`\n${line}`);
      return 0;
    }
    case 'stop': {
      requireInstalled(home);
      const stopped = await operate(home, '停止', () =>
        stop(home, {
          onWait: (what, seconds) =>
            console.log(`已经等了 ${seconds} 秒。${what}。可以关掉这个窗口，它会自己停好`),
        }),
      );
      console.log(stopped ? '已经停好了' : '本来就没有在运行');
      return 0;
    }
    case 'status': {
      const { isRunning, text } = await reportStatus(home);
      console.log(text);
      return isRunning ? 0 : 1;
    }
    case 'logs': {
      const { values, positionals } = options({ follow: { type: 'boolean', short: 'f' } });
      await showLogs(home, logNamesOf(positionals as string[]), { follow: values.follow === true });
      return 0;
    }
    case 'password': {
      const { positionals } = options({});
      refuseRoot();
      requireInstalled(home);
      const name = await operate(home, '重设密码', () =>
        changePassword(home, positionals[0] as string | undefined),
      );
      console.log(
        needsSignIn(home)
          ? `${name} 的密码改好了。原来登录着的网页要重新登录`
          : `${name} 的密码改好了。现在网页不用登录，改成要登录之后才用得上：gfs login on`,
      );
      return 0;
    }
    case 'login': {
      const { values, positionals } = options({ yes: { type: 'boolean', short: 'y' } });
      const [wanted] = positionals;
      refuseRoot();
      requireInstalled(home);
      if (wanted === undefined) {
        console.log(describeSignIn(home));
        return 0;
      }
      if (wanted !== 'on' && wanted !== 'off') {
        throw new Problem('请写 gfs login on（要登录）或者 gfs login off（不用登录）');
      }
      const switched = await operate(home, '改要不要登录', () =>
        switchSignIn(home, wanted === 'on', { confirm: confirmer(values.yes), ...WAITING }),
      );
      const now = wanted === 'on' ? '要登录' : '不用登录';
      console.log(switched ? `改好了，网页现在${now}。\n` : `本来就${now}，没有改`);
      if (switched?.state) showAddress(switched.state);
      return 0;
    }
    case 'setup': {
      const { values } = options({
        files: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        username: { type: 'string' },
        'with-login': { type: 'boolean' },
        // 由 install.sh 传过来。
        'from-docker': { type: 'string' },
        'ignore-missing': { type: 'boolean' },
      });
      refuseRoot();
      claimHome(home);
      const fromDocker = values['from-docker'] as string | undefined;
      await operate(home, '安装', () =>
        setUp(home, {
          fromDocker,
          ignoreMissing: values['ignore-missing'] === true,
          files: values.files as string | undefined,
          yes: values.yes === true,
          username: values.username as string | undefined,
          withLogin: values['with-login'] === true,
        }),
      );
      if (fromDocker !== undefined) {
        const state = await withOperation(home, '启动', () => start(home));
        showAddress(state);
        return 0;
      }
      const command = isPackaged(home) ? `"${commandOf(home)}"` : 'gfs';
      console.log(`\n装好了。启动：\n  ${command} start`);
      if (!needsSignIn(home)) {
        console.log(`网页不用登录：${WHO_CAN_USE}：${command} login on`);
      }
      if (command !== 'gfs') console.log(`以后写着 gfs 的地方，都是指 ${command}`);
      return 0;
    }
    case 'backup': {
      const { positionals } = options({});
      refuseRoot();
      requireInstalled(home);
      const to = positionals[0] === undefined ? undefined : resolve(positionals[0]);
      const { path, record, missing } = await operate(home, '备份', async () => {
        await checkBackupPlace(home, { to });
        console.log('要停下一会儿，做完再启动');
        return uninterrupted(
          async () => (await whileStopped(home, () => createBackup(home, { to }), WAITING)).result,
        );
      });
      const bytes = Object.values(record.files).reduce((sum, file) => sum + file.bytes, 0);
      console.log(
        `备份好了，每个文件都核对过。里面有 ${record.works} 部作品，${describeBytes(bytes)}：\n  ${path}\n\n里面有你保存的密钥，不要发给别人。最好再复制一份到别的硬盘上。\n要恢复时执行：gfs restore "${path}"`,
      );
      if (missing > 0) {
        console.log(`\n注意：有 ${missing} 个图片或视频早就找不到了，备份里也没有`);
      }
      return 0;
    }
    case 'restore': {
      const { values, positionals } = options({ yes: { type: 'boolean', short: 'y' } });
      refuseRoot();
      if (positionals[0] === undefined) {
        const backups = listBackups(home).map(describeBackup);
        console.log(
          backups.length > 0
            ? `有这些备份，新的在前。恢复时写上最后面的目录：gfs restore 目录\n${backups.join('\n')}`
            : `${home.backups} 里还没有备份。放在别处的，写上它的目录：gfs restore 目录`,
        );
        const asides = existsSync(home.root) ? listAsides(home).map(describeAside) : [];
        if (asides.length > 0) {
          console.log(
            `\n还有恢复或更新时挪开的数据。恢复错了想反悔，也是写上最后面的目录：\n${asides.join('\n')}`,
          );
        }
        return 0;
      }
      const backup = backupPathOf(home, positionals[0]);
      requireInstalled(home);
      const isBack = isAside(home, backup);
      const { aside, state } = await operate(home, '恢复', () =>
        (isBack ? restoreAside : restore)(home, backup, {
          confirm: confirmer(values.yes),
          ...WAITING,
        }),
      );
      const how = needsSignIn(home)
        ? `用${isBack ? '' : '备份'}那时的用户名和密码登录`
        : '网页不用登录';
      console.log(`\n${isBack ? '换回来了' : '恢复好了'}，${how}。`);
      if (aside) {
        console.log(
          `原来的数据在 ${aside}，里面也有密钥。恢复错了，执行 gfs restore "${aside}" 换回来；确定不用了再自己删掉。`,
        );
      }
      if (state) showAddress(state);
      else console.log('启动：gfs start');
      return 0;
    }
    case 'update': {
      const { values, positionals } = options({
        sha256: { type: 'string' },
        files: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        check: { type: 'boolean' },
        older: { type: 'boolean' },
      });
      refuseRoot();
      requireInstalled(home);
      if (!isPackaged(home)) throw new Problem('直接从代码运行的，用 git 更新');
      const [archive] = positionals;
      const chosen = {
        files: values.files as string | undefined,
        yes: values.yes === true,
        older: values.older === true,
        confirm: confirmer(values.yes),
        ...WAITING,
      };
      if (archive === undefined) {
        const latest = await readLatest();
        const now = programVersion();
        if (!isNewer(latest.version, now)) {
          console.log(`现在就是最新的：${now}`);
          return 0;
        }
        console.log(`有新的一版：${latest.version}，现在是 ${now}`);
        if (values.check) {
          console.log('更新：gfs update');
          return 0;
        }
        const file = packageFor(latest, currentPlatform());
        const updated = await operate(home, '更新', async () => {
          const path = await download(file, home.downloads, { offline: chosen.files });
          const done = await update(home, { ...chosen, archive: path, sha256: file.sha256 });
          await rm(path, { force: true });
          return done;
        });
        return reportUpdated(home, updated);
      }
      const updated = await operate(home, '更新', () =>
        update(home, {
          ...chosen,
          archive: resolve(archive),
          sha256: values.sha256 as string | undefined,
        }),
      );
      return reportUpdated(home, updated);
    }
    case 'import': {
      const { values, positionals } = options({ 'ignore-missing': { type: 'boolean' } });
      refuseRoot();
      requireInstalled(home);
      const [directory] = positionals;
      if (directory === undefined)
        throw new Problem('请写明旧的代码目录，例如 gfs import ~/green-fruit-studio');
      const { result, state } = await operate(home, '搬家', () =>
        uninterrupted(() =>
          whileStopped(
            home,
            () => importFrom(home, directory, { ignoreMissing: values['ignore-missing'] === true }),
            WAITING,
          ),
        ),
      );
      console.log(`\n${describeImported(result).join('\n')}\n`);
      if (state) showAddress(state);
      else console.log('启动：gfs start');
      return 0;
    }
    // 由 Claude Code 或 Codex 启动。用到才载入，别的命令不用等它。
    // 下面几条由程序自己用。tools 和 switch 由更新的命令交给新的一版做。
    case 'tools': {
      const { values } = options({
        node: { type: 'boolean' },
        files: { type: 'string' },
        yes: { type: 'boolean' },
      });
      if (values.node) {
        console.log(thisProgram(home).node);
        return 0;
      }
      await ensureTools(home, {
        files: values.files as string | undefined,
        yes: values.yes === true,
      });
      const hint = hintWhilePreparing(home);
      if (hint) console.log(hint);
      return 0;
    }
    case 'switch':
      await switchToThisProgram(home);
      return 0;
    case 'supervise': {
      const { values } = options({ check: { type: 'boolean' } });
      const code = await supervise(home, { check: values.check === true });
      // 马上退出，不等还开着的连接之类的。
      return process.exit(code);
    }
    case 'version':
      console.log(programVersion());
      return 0;
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    default:
      throw new Problem(`没有 ${command} 这个命令\n\n${HELP}`);
  }
}

const WAITING = {
  onWait: (what: string, seconds: number) => console.log(`已经等了 ${seconds} 秒。${what}`),
};

const confirmer = (yes: unknown) => async (question: string) => {
  if (yes === true) return true;
  if (!process.stdin.isTTY) {
    throw new Problem('这里没有可以输入的终端。确定要做的话，加上 --yes 再执行一次');
  }
  return askYes(question);
};

function reportUpdated(home: Home, updated: Awaited<ReturnType<typeof update>>): number {
  if (!updated) return 0;
  const done = updated.isOlder ? '换回旧的一版了' : '更新好了';
  console.log(`\n${done}，现在是 ${updated.version}。换之前的备份在 ${updated.backup}\n`);
  if (updated.state) showAddress(updated.state);
  else console.log('启动：gfs start');
  const hint = updated.isOlder ? hintAfterOlder(home, updated.version) : hintAfterUpdate(home);
  if (hint) console.log(`\n${hint}`);
  return 0;
}

function showAddress(state: State): void {
  console.log('studio 正在运行，关掉这个窗口也不会停。\n');
  if (state.portNote) console.log(`${state.portNote}\n`);
  console.log(describeAddress(state.port ?? 0));
}

/** 已经更新成别的一版，这条命令要交给它做。 */
class ReplacedError extends Error {}

/**
 * 排队做一件会改变状态的事。先把上次做到一半的做完。等的时候别的窗口可能刚更新过，这一份旧程序就不能再碰升级
 * 过的数据，交给新的一版重新执行这条命令。
 */
async function operate<T>(home: Home, what: string, action: () => Promise<T>): Promise<T> {
  return withOperation(home, what, async () => {
    const refuseReplaced = () => {
      const current = currentVersion(home);
      if (isPackaged(home) && current && current !== thisProgram(home).version) {
        throw new ReplacedError();
      }
    };
    refuseReplaced();
    if (readPending(home)) {
      await uninterrupted(() => finishPending(home));
      refuseReplaced();
    }
    // 上次恢复或搬家时被强行结束，准备到一半的。拿着排队的锁，所以不会是别的窗口正在准备的。
    if (existsSync(home.incoming)) await discardIncoming(home);
    return action();
  });
}

async function runCurrent(home: Home, args: string[]): Promise<number> {
  const child = spawn(commandOf(home), args, { stdio: 'inherit' });
  const [code] = (await once(child, 'exit')) as [number | null];
  return code ?? 1;
}

function showError(error: unknown): void {
  process.exitCode = 1;
  if (isAborted(error)) {
    const isSetup = process.argv[2] === 'setup';
    console.error(
      isSetup ? '\n没有装完。再执行一次会接着装' : '\n没有做完，按了 Ctrl+C。再执行一次就行',
    );
    process.exitCode = 130;
  } else if (isDiskFull(error)) {
    console.error(
      '磁盘满了，没有做完。请腾出一些空间，再执行一次。已经有的作品不受影响；不确定做到哪里了，先执行 gfs status 看一下',
    );
  } else if (isForbidden(error)) {
    console.error(
      `没有权限读写 ${(error as NodeJS.ErrnoException).path ?? '安装目录'}。它应该是你自己的，可能用 sudo 执行过别的命令，改了它的主人`,
    );
  } else {
    console.error(error instanceof Problem ? error.message : error);
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof ReplacedError) {
    process.exitCode = await runCurrent(homeFromEnv(), process.argv.slice(2));
  } else {
    showError(error);
  }
}
