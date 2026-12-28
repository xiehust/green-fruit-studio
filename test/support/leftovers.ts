import { execFile } from 'node:child_process';
import { readFile, readlink } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** 测试数据库容器的名字，后面是随机编号。 */
export const NAME_PREFIX = 'green-fruit-test-';
const NAME = new RegExp(`^${NAME_PREFIX}[0-9a-f]{8}$`);
/** 容器上记着是哪个测试进程建的。没有这个标签的容器，一律不认。 */
export const OWNER_LABEL = 'green-fruit-studio.test-owner';

/**
 * 进程号只在同一次开机、同一个进程空间里有意义。Docker 可能是几台机器或几个容器共用的，
 * 在那里看到的进程号，在这里查不到不代表它已经结束。读不到时返回 null，这时什么都不清理。
 */
async function readScope(): Promise<string | null> {
  try {
    const boot = await readFile('/proc/sys/kernel/random/boot_id', 'utf8');
    return `${boot.trim()} ${await readlink('/proc/self/ns/pid')}`;
  } catch {
    return null;
  }
}

/** 写进标签的内容。 */
export async function ownerOf(pid: number): Promise<string | null> {
  const scope = await readScope();
  return scope && `${scope} ${pid}`;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 只有 ESRCH 表示没有这个进程。没有权限时，进程是在的。
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** 确定是以前的测试留下的：名字和标签都对，而且建它的进程就在这里，已经结束了。拿不准就不算。 */
function isLeftover(name: string, owner: string, scope: string): boolean {
  if (!NAME.test(name) || !owner.startsWith(`${scope} `)) return false;
  const pid = owner.slice(scope.length + 1);
  return /^[1-9]\d*$/.test(pid) && !isRunning(Number(pid));
}

/**
 * 删掉以前的测试被强行中断时留下的数据库容器，返回它们的名字。正在运行的测试、没有标签的容器和
 * 别的项目的容器都不动。清理失败不影响这次测试。
 */
export async function removeLeftovers(): Promise<string[]> {
  const scope = await readScope();
  if (!scope) return [];
  const removed: string[] = [];
  try {
    const { stdout } = await run('docker', [
      ...['ps', '--all', '--no-trunc', '--filter', `label=${OWNER_LABEL}`],
      ...['--format', `{{.ID}}\t{{.Names}}\t{{.Label "${OWNER_LABEL}"}}`],
    ]);
    for (const line of stdout.split('\n')) {
      const [id = '', name = '', owner = ''] = line.split('\t');
      if (!isLeftover(name, owner, scope)) continue;
      // 用编号删，不用名字。另一个测试可能正好也在清理，删过了就算了。
      const done = await run('docker', ['rm', '--force', '--volumes', id]).then(
        () => true,
        () => false,
      );
      if (done) removed.push(name);
    }
  } catch (error) {
    console.warn('没有清理以前留下的测试容器', error instanceof Error ? error.message : error);
  }
  if (removed.length > 0) {
    console.log(`清掉了 ${removed.length} 个以前中断的测试留下的数据库容器：${removed.join('、')}`);
  }
  return removed;
}
