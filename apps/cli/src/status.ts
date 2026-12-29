import { existsSync } from 'node:fs';
import { describeBytes, freeBytes, LOW_DISK_BYTES } from './files.ts';
import type { Home } from './home.ts';
import { isStudioLocked } from './lock.ts';
import { messageOf } from './problem.ts';
import { readSecrets, readSettings } from './settings.ts';
import { describeAddress } from './ssh.ts';
import { describeProblem, describeStopping } from './start.ts';
import { PART_LABELS, PART_NAMES, readState, type State } from './state.ts';
import { findLeftovers } from './supervisor.ts';

/** 磁盘快满时的提醒，够用时返回空。 */
export function warnAboutDisk(home: Home): string[] {
  const free = freeBytes(home.root);
  if (free >= LOW_DISK_BYTES) return [];
  return [
    `注意：磁盘只剩 ${describeBytes(free)}。满了之后不能生成和上传，数据库也会停下。请腾出一些空间`,
  ];
}

function since(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} 小时` : `${Math.floor(hours / 24)} 天`;
}

function describeParts(state: State): string[] {
  return PART_NAMES.map((name) => {
    const part = state.parts[name];
    if (!part) return `  ${PART_LABELS[name]}：没有在运行，正在重新启动`;
    const restarted = part.restarts > 0 ? `，自己退出过 ${part.restarts} 次，都拉起来了` : '';
    return `  ${PART_LABELS[name]}：运行了 ${since(part.since)}${restarted}`;
  });
}

/** 坏了的设置和密钥文件，启动之前就看得出来。 */
function findBrokenFiles(home: Home): string[] {
  return [readSettings, readSecrets].flatMap((read) => {
    try {
      read(home);
      return [];
    } catch (error) {
      return [`启动不了：${messageOf(error)}`];
    }
  });
}

export interface StatusReport {
  isRunning: boolean;
  text: string;
}

export async function reportStatus(home: Home): Promise<StatusReport> {
  if (!existsSync(home.database)) {
    return { isRunning: false, text: `${home.root} 里还没有装好 studio。请先执行 install.sh` };
  }
  const state = readState(home);
  const isLocked = isStudioLocked(home);
  const isRunning = isLocked && state?.status === 'running';
  const lines: string[] = [];
  if (isLocked && state) {
    const words = { starting: '正在启动', running: '正在运行', stopping: '正在停止' } as const;
    const status = state.status in words ? words[state.status as keyof typeof words] : '正在停止';
    lines.push(`${status}，版本 ${state.version}`);
    if (isRunning) lines.push(...describeParts(state));
    if (state.waiting) lines.push(`  ${state.waiting}`);
    if (state.status === 'stopping') {
      lines.push(`  ${describeStopping(home)}`);
    }
    if (state.portNote) lines.push(state.portNote);
    if (isRunning && state.port) lines.push('', describeAddress(state.port));
  } else if (state?.status === 'failed') {
    lines.push(`停下了。${describeProblem(state)}`, '看详细的日志：gfs logs');
  } else if (state && state.status !== 'stopped') {
    const leftovers = await findLeftovers(home, state);
    lines.push(
      leftovers.length > 0
        ? '管理进程意外退出了，它启动的几个正在收尾。执行 gfs start 会重新接上'
        : '没有在运行。上次没有正常停止，可能是电脑重启过。执行 gfs start 启动，数据会自己恢复',
    );
  } else {
    lines.push('没有在运行。执行 gfs start 启动');
  }
  if (!isLocked) lines.push(...findBrokenFiles(home));
  lines.push('', `数据在 ${home.data}，磁盘还剩 ${describeBytes(freeBytes(home.root))}`);
  lines.push(...warnAboutDisk(home));
  return { isRunning, text: lines.join('\n') };
}
