import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Database, findUnknownMigrations, migrateToLatest } from '@green-fruit/db';
import { transitions } from '@green-fruit/jobs';
import { type Kysely, sql } from 'kysely';
import type pg from 'pg';
import { withKysely } from './accounts.ts';
import { describeTime, isDisposable, isMedia, postgresMajorOf, readBackup } from './backup.ts';
import { copyAll, removeAll, requireSpace } from './copy.ts';
import { type Home, withData } from './home.ts';
import { isStudioLocked, lockStudio } from './lock.ts';
import { freshPath, stampOf, swapData } from './pending.ts';
import { connectionOf, SPARE_SOCKET, stopOrphan, withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { readSecrets, readSettings } from './settings.ts';
import { type OnWait, whileStopped } from './start.ts';
import type { State } from './state.ts';
import { currentPlatform, POSTGRES_MAJOR } from './tools.ts';
import { uninterrupted } from './uninterrupted.ts';

/** 真实任务里和花钱有关的几项。这几列从有任务表起就有，旧的数据库也读得出来。 */
interface RealJob {
  id: string;
  status: string;
  cost_cents: number;
  cost_state: string;
}

async function readRealJobs(db: Kysely<Database>): Promise<RealJob[]> {
  const { rows } = await sql<RealJob>`
    select id, status, cost_cents, cost_state from jobs where not simulated`.execute(db);
  return rows;
}

/** 备份之后交给过供应商的真实任务。 */
export interface LaterJobs {
  count: number;
  cents: number;
}

/**
 * 现在的数据里，哪些是备份之后才交给供应商的：备份里没有，或者当时还没有交上去，现在交上去了，而且没有确定
 * 不收费。
 */
function compareJobs(now: RealJob[], then: RealJob[]): LaterJobs {
  const before = new Map(then.map((job) => [job.id, job.status]));
  const later = now.filter(({ id, status, cost_state }) => {
    const was = before.get(id);
    const wasWaiting = was === undefined || was === 'queued' || was === 'submitting';
    return wasWaiting && status !== 'queued' && cost_state !== 'released';
  });
  return { count: later.length, cents: later.reduce((sum, job) => sum + job.cost_cents, 0) };
}

/** 没有用上的，或者上次强行结束时留下的。数据库可能还开着，要先停掉。 */
export async function discardIncoming(home: Home): Promise<void> {
  await stopOrphan(withData(home, home.incoming).database);
  await removeAll(home.incoming);
}

export interface Prepared {
  /** 备份里的真实任务，处理之前的样子。 */
  jobs: RealJob[];
  /** 还没有交上去、改成要人核对的。 */
  settled: { unknown: number; failed: number };
  upgraded: string[];
  works: number;
  takenAt: string;
}

/**
 * 从备份做出一份可以直接用的数据，放在 incoming，现在的数据一点也不碰，所以可以在运行时做。做的时候核对每个
 * 文件，升级数据库。
 *
 * settle：备份之后可能提交过任务，备份里还没有交上去的都改成要人核对，见 settleRestored。确定没有启动过后台
 * 的（更新到一半换回来），才可以保持原样。
 */
export async function prepareIncoming(
  home: Home,
  backup: string,
  { settle, upgrade = true }: { settle: boolean; upgrade?: boolean },
): Promise<Prepared> {
  const record = readBackup(backup);
  if (record.platform !== currentPlatform()) {
    throw new Problem(
      `这份备份是在 ${record.platform} 上做的，这台机器是 ${currentPlatform()}。数据库的文件不能换一种系统用，所以恢复不了`,
    );
  }
  // 自动做的备份本来就和数据共用图片和视频，不用再占一份。
  const isShared = (path: string) => record.automatic && isMedia(path);
  const total = Object.entries(record.files)
    .filter(([path]) => !isShared(path))
    .reduce((sum, [, file]) => sum + file.bytes, 0);
  await discardIncoming(home);
  requireSpace(home.root, total, '恢复');
  const incoming = withData(home, home.incoming);
  try {
    await copyAll(backup, home.incoming, {
      skip: (path) => path === 'backup.json' || isDisposable(path),
      share: isShared,
      expected: record.files,
    });
    const major = await postgresMajorOf(incoming.database);
    if (major !== POSTGRES_MAJOR) {
      throw new Problem(
        `备份里的数据库是 PostgreSQL ${major} 的，这一版 studio 用的是 ${POSTGRES_MAJOR}`,
      );
    }
    readSecrets(incoming);
    readSettings(incoming);
    return await withPostgres(
      home,
      { directory: incoming.database, socket: SPARE_SOCKET },
      (config) =>
        withKysely(config, async (db) => {
          const unknown = await findUnknownMigrations(db);
          if (unknown.length > 0) {
            throw new Problem(
              '这份备份比现在的程序新，恢复了也打不开。请先更新 studio，再恢复这份备份。现在的数据没有动过',
            );
          }
          const upgraded = upgrade ? await migrateToLatest(db) : [];
          const jobs = await readRealJobs(db);
          const settled = settle
            ? await transitions.settleRestored(db, describeTime(record.takenAt))
            : { unknown: 0, failed: 0 };
          return { jobs, settled, upgraded, works: record.works, takenAt: record.takenAt };
        }),
    );
  } catch (error) {
    await discardIncoming(home);
    throw error;
  }
}

/** 现在的数据里，备份之后提交过的真实任务。读不出来返回 null，例如数据库坏了。 */
export async function readLaterJobs(
  home: Home,
  then: RealJob[],
  /** 调用的人已经停下 studio，拿着锁。 */
  { holdsLock = false } = {},
): Promise<LaterJobs | null> {
  if (!existsSync(home.database)) return { count: 0, cents: 0 };
  const read = (config: pg.PoolConfig) =>
    withKysely(config, async (db) => compareJobs(await readRealJobs(db), then));
  try {
    if (holdsLock) return await withPostgres(home, {}, read);
    if (isStudioLocked(home)) return await read(connectionOf(home));
    const lock = lockStudio(home);
    if (!lock) return await read(connectionOf(home));
    try {
      return await withPostgres(home, {}, read);
    } finally {
      lock.release();
    }
  } catch {
    return null;
  }
}

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

export function describeLater(later: LaterJobs | null): string {
  if (!later)
    return '现在的数据读不出来，所以列不出备份之后提交过哪些真实任务。请到供应商的控制台核对';
  if (later.count === 0) return '备份之后没有提交过要花真钱的任务';
  return `备份之后提交过 ${later.count} 个真实任务，共 ${yuan(later.cents)}（还没有结果的按预计算）。恢复之后，studio 里看不到这些花费和结果，钱不会退`;
}

export function describeSettled({ unknown, failed }: Prepared['settled']): string[] {
  return [
    ...(unknown > 0
      ? [
          `备份里有 ${unknown} 个真实任务还没有交给供应商，备份之后可能已经交过，所以不会自动再交，改成“状态不明”，预算先占着。请到供应商的控制台核对，再在“生成记录”里处理：找得到就填编号，没有交过就确认没有提交`,
        ]
      : []),
    ...(failed > 0
      ? [
          `还有 ${failed} 个在排队的拆剧本、整理提示词或等着它的出图，改成“没有成功”，花费先按预计的记，可以重新来一次`,
        ]
      : []),
  ];
}

interface RestoreOptions {
  confirm(question: string): Promise<boolean>;
  say?: (text: string) => void;
  onWait?: OnWait;
}

/**
 * 恢复一份备份。先在旁边做好，再说清楚会怎么样，同意之后才停下、换过去。现在的数据挪到一边，不删。恢复的起不
 * 来就自动换回来。
 */
export async function restore(
  home: Home,
  backup: string,
  { confirm, say = console.log, onWait }: RestoreOptions,
): Promise<{ aside: string | null; state: State | null }> {
  say('核对备份');
  const prepared = await prepareIncoming(home, backup, { settle: true });
  const hasData = existsSync(home.data);
  const aside = freshPath(join(home.root, `data-before-restore-${stampOf()}`));
  const later = await readLaterJobs(home, prepared.jobs);
  say(
    [
      '',
      `要恢复到 ${describeTime(prepared.takenAt)} 的样子，当时有 ${prepared.works} 部作品。`,
      ...(hasData
        ? [
            `在那之后做的内容、花的钱、改的设置和密码，恢复之后都看不到了。`,
            describeLater(later),
            ...describeSettled(prepared.settled),
            `现在的数据不删，挪到 ${aside}`,
          ]
        : describeSettled(prepared.settled)),
      '',
    ].join('\n'),
  );
  if (!(await confirm('要恢复吗？'))) {
    await discardIncoming(home);
    throw new Problem('没有恢复，现在的数据没有动过');
  }
  return uninterrupted(async () => {
    const { state } = await whileStopped(
      home,
      async () => {
        const last = hasData ? await readLaterJobs(home, prepared.jobs, { holdsLock: true }) : null;
        if (last && later && last.count !== later.count) say(describeLater(last));
        await swapData(home, { aside, keepAside: true });
      },
      onWait ? { onWait } : undefined,
      async () => {
        // 恢复的起不来，换回原来的。这一份从来没有好好启动过，可以从备份再做，所以不留。
        await swapData(home, {
          aside: freshPath(join(home.root, `data-failed-restore-${stampOf()}`)),
          keepAside: false,
          from: aside,
        });
      },
    );
    return { aside: hasData ? aside : null, state };
  });
}

export const backupPathOf = (home: Home, given: string) =>
  given.includes('/') || existsSync(given) ? resolve(given) : join(home.backups, given);
