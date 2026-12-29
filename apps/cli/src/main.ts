import { type ParseArgsConfig, parseArgs } from 'node:util';
import { changePassword } from './accounts.ts';
import { homeFromEnv } from './home.ts';
import { withOperation } from './lock.ts';
import { logNamesOf, showLogs } from './logs.ts';
import { isAborted, isDiskFull, isForbidden, messageOf, Problem } from './problem.ts';
import { claimHome, commandOf, isPackaged, refuseRoot, setUp } from './setup.ts';
import { describeAddress } from './ssh.ts';
import { requireInstalled, start, stop } from './start.ts';
import { reportStatus, warnAboutDisk } from './status.ts';
import { supervise } from './supervisor.ts';
import { programVersion } from './version.ts';

const HELP = `用法：gfs 命令

  start      启动，已经在运行时只告诉你网址。--port 4200 可以换端口
  stop       停下，全部停好才返回
  status     看有没有在运行，网址是什么，有没有问题
  logs       看日志。logs api 只看一个，-f 一直显示新的
  password   重设登录密码。有几个账号时写上用户名
  setup      检查要用的程序，缺了就补上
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
      const state = await withOperation(home, '启动', () =>
        start(home, {
          port,
          onWait: (what, seconds) => console.log(`已经等了 ${seconds} 秒。${what}`),
        }),
      );
      console.log('studio 正在运行，关掉这个窗口也不会停。\n');
      if (state.portNote) console.log(`${state.portNote}\n`);
      console.log(describeAddress(state.port ?? 0));
      for (const line of warnAboutDisk(home)) console.log(`\n${line}`);
      return 0;
    }
    case 'stop': {
      requireInstalled(home);
      const stopped = await withOperation(home, '停止', () =>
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
      const name = await withOperation(home, '重设密码', () =>
        changePassword(home, positionals[0] as string | undefined),
      );
      console.log(`${name} 的密码改好了。原来登录着的网页要重新登录`);
      return 0;
    }
    case 'setup': {
      const { values } = options({
        files: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        username: { type: 'string' },
      });
      refuseRoot();
      claimHome(home);
      await withOperation(home, '安装', () =>
        setUp(home, {
          files: values.files as string | undefined,
          yes: values.yes === true,
          username: values.username as string | undefined,
        }),
      );
      const command = isPackaged(home) ? `"${commandOf(home)}"` : 'gfs';
      console.log(`\n装好了。启动：\n  ${command} start`);
      if (command !== 'gfs') console.log(`以后写着 gfs 的地方，都是指 ${command}`);
      return 0;
    }
    case 'supervise': {
      const code = await supervise(home);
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

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.exitCode = 1;
  if (isAborted(error)) {
    const isSetup = process.argv[2] === 'setup';
    console.error(
      isSetup ? '\n没有装完。再执行一次会接着装' : '\n没有做完，按了 Ctrl+C。再执行一次就行',
    );
    process.exitCode = 130;
  } else if (isDiskFull(error)) {
    console.error('磁盘满了，没有做完。请腾出一些空间，再执行一次会接着做。已经有的作品不受影响');
  } else if (isForbidden(error)) {
    console.error(
      `没有权限读写 ${(error as NodeJS.ErrnoException).path ?? '安装目录'}。它应该是你自己的，可能用 sudo 执行过别的命令，改了它的主人`,
    );
  } else {
    console.error(error instanceof Problem ? error.message : error);
  }
}
