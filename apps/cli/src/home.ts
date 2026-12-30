import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { Problem } from './problem.ts';

/** 正在运行的这一份程序放在哪里：装好的是 programs/<版本>，开发时就是仓库。 */
export const PROGRAM_ROOT = resolve(import.meta.dirname, '../../..');

/** 安装目录里有什么。用户的东西都在 data 里，别的删掉可以重新装。 */
export interface Home {
  root: string;
  /** 作品、图片、视频、设置和密钥。 */
  data: string;
  database: string;
  media: string;
  settings: string;
  secrets: string;
  /** 给人改的设置，写法和 .env 一样。 */
  options: string;
  /** 下载来的 Node、PostgreSQL 和 FFmpeg。 */
  tools: string;
  downloads: string;
  programs: string;
  /** 备份放在这里，除非主人指定了别处。 */
  backups: string;
  /** 正在准备的一份数据，准备好了才换进来。 */
  incoming: string;
  /** 正在换数据或者更新时记下做到哪一步，中途断电之后接着做，或者换回来。 */
  pending: string;
  /** 这一套已经搬到别的电脑去了，有它就不能启动，见 moved.ts。不放在 data 里，它会整个换掉。 */
  moved: string;
  /** 数据库的 socket。 */
  run: string;
  /**
   * 正在运行时拿着的锁、改变状态的命令排队用的锁，和现在的状态。不放在 run 和 logs 里：运行时把那两个删掉了，也还
   * 找得到、停得下。也不放在 data 里，它会整个换掉。
   */
  studioLock: string;
  operationLock: string;
  state: string;
  logs: string;
  /** 只有我们建的目录里有它，免得误删别人的东西。 */
  marker: string;
}

export function homeFromEnv(env: NodeJS.ProcessEnv = process.env): Home {
  const root = env.GREEN_FRUIT_HOME || join(homedir(), '.green-fruit');
  if (!isAbsolute(root)) throw new Problem('GREEN_FRUIT_HOME 要写完整的路径，以 / 开头');
  return homeAt(root);
}

/** 一份数据里有什么。备份里也是这样放的。 */
const dataAt = (data: string) => ({
  data,
  database: join(data, 'db'),
  media: join(data, 'media'),
  settings: join(data, 'settings.json'),
  secrets: join(data, 'secrets.json'),
  options: join(data, 'options.env'),
});

/** agent 从这里进来。和数据库的 socket 放在一起，那个目录只有这个用户能进。 */
export const agentSocketOf = (home: Home): string => join(home.run, 'agent.sock');

/** 程序和工具不变，数据换成别处的一份。 */
export const withData = (home: Home, data: string): Home => ({ ...home, ...dataAt(data) });

/** 链接都换成真的位置。还没有建的，从已经有的那一层算起。 */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/**
 * 家目录可能是一个链接，例如指向另一块磁盘。Node 说的程序位置、系统说的进程目录都是真的位置，所以这里也先换成
 * 真的，不然比不上，会当成不是同一个地方。
 */
export function homeAt(path: string): Home {
  const root = realPath(resolve(path));
  const run = join(root, 'run');
  return {
    root,
    ...dataAt(join(root, 'data')),
    tools: join(root, 'tools'),
    downloads: join(root, 'downloads'),
    programs: join(root, 'programs'),
    backups: join(root, 'backups'),
    incoming: join(root, 'incoming'),
    pending: join(root, 'pending.json'),
    moved: join(root, 'moved.json'),
    run,
    studioLock: join(root, 'studio.lock'),
    operationLock: join(root, 'operation.lock'),
    state: join(root, 'state.json'),
    logs: join(root, 'logs'),
    marker: join(root, '.green-fruit-home'),
  };
}
