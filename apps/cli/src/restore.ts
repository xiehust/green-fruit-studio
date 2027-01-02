import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  type Database,
  findUnknownMigrations,
  migrateExactly,
  migrateToLatest,
  unknownAmong,
} from '@green-fruit/db';
import { isFreeJob, transitions } from '@green-fruit/jobs';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { withKysely } from './accounts.ts';
import { describeAgentMoney } from './agent-money.ts';
import {
  type BackupRecord,
  describeTime,
  isDisposable,
  isMedia,
  type PortableRecord,
  postgresMajorOf,
  readBackup,
  tableFile,
} from './backup.ts';
import { copyAll, removeAll, requireSpace } from './copy.ts';
import { sha256Of } from './download.ts';
import { type Home, withData } from './home.ts';
import { tryKeys } from './keys.ts';
import { describeLeftBehind } from './left-behind.ts';
import { isStudioLocked, lockStudio } from './lock.ts';
import { clearMoved, readMoved, STAY } from './moved.ts';
import { freshPath, stampOf, swapData } from './pending.ts';
import { connectionOf, createCluster, SPARE_SOCKET, stopOrphan, withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { currentVersion, isPackaged } from './programs.ts';
import { needsSignIn, readSecrets, readSettings } from './settings.ts';
import { describeChange, WHO_CAN_USE } from './sign-in.ts';
import { type OnWait, whileStopped } from './start.ts';
import type { State } from './state.ts';
import {
  type Digest,
  differentTables,
  fillTables,
  readLinesFrom,
  readTables,
  SAME_FORMAT,
} from './tables.ts';
import { currentPlatform, POSTGRES_MAJOR } from './tools.ts';
import { uninterrupted } from './uninterrupted.ts';

/** 真实任务里和花钱有关的几项。这几列从有任务表起就有，旧的数据库也读得出来。 */
export interface RealJob {
  id: string;
  status: string;
  cost_cents: number;
  cost_state: string;
  /** 交给自己部署的机器的，不收钱。 */
  is_free: boolean;
  /** 供应商太忙拒绝过几次。旧的数据库没有这一列，当作 0。 */
  busy_refusals: number;
}

async function readRealJobs(db: Kysely<Database>): Promise<RealJob[]> {
  const { rows } = await sql<Omit<RealJob, 'is_free'> & { model: string }>`
    select id, status, cost_cents, cost_state, model,
        coalesce((to_jsonb(jobs) ->> 'busy_refusals')::int, 0) as busy_refusals
      from jobs where not simulated
        -- agent 自己拆的剧本没有交给供应商。旧的数据库没有这一列。
        and not (kind = 'breakdown' and to_jsonb(jobs) ->> 'agent_activity_id' is not null)
        -- 自己上传的录音、导入的视频也没有。
        and model not in ('recording', 'imported')`.execute(db);
  return [...rows, ...(await readDeletedJobs(db))].map(({ model, ...row }) => ({
    ...row,
    is_free: isFreeJob({ model, simulated: false }),
  }));
}

/** 作品删掉了的，花过的钱还记着。旧的数据库没有这张表。 */
async function readDeletedJobs(db: Kysely<Database>) {
  const { rows } = await sql<{ name: string | null }>`
    select to_regclass('deleted_costs')::text as name`.execute(db);
  if (!rows[0]?.name) return [];
  const deleted = await sql<Omit<RealJob, 'is_free'> & { model: string }>`
    select job_id as id, 'succeeded' as status, cents as cost_cents, 'settled' as cost_state,
        model, 0 as busy_refusals
      from deleted_costs where not simulated and model not like 'agent:%'
        and model not in ('recording', 'imported')`.execute(db);
  return deleted.rows;
}

/** 备份之后交出去过的真实任务。 */
export interface LaterJobs {
  /** 交给供应商的，要花钱。 */
  count: number;
  cents: number;
  /** 交给自己部署的机器的，不收钱，不在 count 里。 */
  free: number;
}

/**
 * 现在的数据里，哪些是备份之后才交给供应商的：备份里没有，或者当时还没有交上去，现在交上去了，而且没有确定
 * 不收费。当时太忙停下、之后又试过的也算：每试一次都可能再扣一次费。
 */
export function compareJobs(now: RealJob[], then: RealJob[]): LaterJobs {
  const before = new Map(then.map((job) => [job.id, job]));
  const isLater = now.filter((job) => {
    const was = before.get(job.id);
    if (job.cost_state === 'released') return false;
    const refusedSince = job.busy_refusals > (was?.busy_refusals ?? 0);
    // 还没有交，或者点了再试、还没有轮到。
    if (job.status === 'queued' && !refusedSince) return false;
    if (!was || was.status === 'queued' || was.status === 'submitting') return true;
    const wasBusy = was.status === 'unknown' && was.busy_refusals > 0;
    return wasBusy && (job.status !== 'unknown' || refusedSince);
  });
  const later = isLater.filter((job) => !job.is_free);
  return {
    count: later.length,
    cents: later.reduce((sum, job) => sum + job.cost_cents, 0),
    free: isLater.length - later.length,
  };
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
  settled: transitions.Settled;
  upgraded: string[];
  works: number;
  takenAt: string;
  /** 恢复之后还要主人做什么。 */
  notes: string[];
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
  await discardIncoming(home);
  const incoming = withData(home, home.incoming);
  try {
    if (record.format === 1) await copyData(home, backup, record);
    else await rebuildData(home, backup, record);
    readSecrets(incoming);
    readSettings(incoming);
    return await withPostgres(
      home,
      { directory: incoming.database, socket: SPARE_SOCKET },
      (config) =>
        withKysely(config, async (db) => {
          if ((await findUnknownMigrations(db)).length > 0) throw tooNew();
          const upgraded = upgrade ? await migrateToLatest(db) : [];
          const jobs = await readRealJobs(db);
          // 下面就要收回了，先数好。
          const agent = settle ? await describeAgentMoney(db, '恢复时') : [];
          const settled = settle
            ? await transitions.settleRestored(db, describeTime(record.takenAt))
            : { unknown: 0, onOwnMachine: 0, failed: 0, music: 0, retried: 0 };
          return {
            jobs,
            settled,
            upgraded,
            works: record.works,
            takenAt: record.takenAt,
            notes: [
              ...agent,
              ...(record.format === 2 ? await describeArrival(db, incoming, record) : []),
            ],
          };
        }),
    );
  } catch (error) {
    await discardIncoming(home);
    throw error;
  }
}

const tooNew = () =>
  new Problem(
    '这份备份比现在的程序新，恢复了也打不开。请先更新 studio，再恢复这份备份。现在的数据没有动过',
  );

/** 直接复制数据库文件的那种备份。 */
async function copyData(
  home: Home,
  backup: string,
  record: Extract<BackupRecord, { format: 1 }>,
): Promise<void> {
  if (record.platform !== currentPlatform()) {
    throw new Problem(
      `这份备份是在 ${record.platform} 上做的，这台机器是 ${currentPlatform()}。数据库的文件不能换一种系统用，所以恢复不了。请到原来那台电脑上执行 gfs backup --portable，做一份哪种电脑都能用的`,
    );
  }
  // 自动做的备份本来就和数据共用图片和视频，不用再占一份。
  const isShared = (path: string) => record.automatic && isMedia(path);
  requireSpace(
    home.root,
    sizeOf(record, (path) => !isShared(path)),
    '恢复',
  );
  await copyAll(backup, home.incoming, {
    skip: (path) => path === 'backup.json' || isDisposable(path),
    share: isShared,
    expected: record.files,
  });
  const major = await postgresMajorOf(withData(home, home.incoming).database);
  if (major !== POSTGRES_MAJOR) {
    throw new Problem(
      `备份里的数据库是 PostgreSQL ${major} 的，这一版 studio 用的是 ${POSTGRES_MAJOR}`,
    );
  }
}

const sizeOf = ({ files }: BackupRecord, wanted: (path: string) => boolean) =>
  Object.entries(files)
    .filter(([path]) => wanted(path))
    .reduce((sum, [, { bytes }]) => sum + bytes, 0);

/** 按表写成文字的那种：建一个空的数据库，照备份执行过的迁移建表，写进去，逐表核对。 */
async function rebuildData(home: Home, backup: string, record: PortableRecord): Promise<void> {
  if (unknownAmong(record.migrations).length > 0) throw tooNew();
  const isTable = (path: string) => path.startsWith('tables/');
  // 写进数据库之后还有索引和日志，占的地方比文字多。
  requireSpace(home.root, sizeOf(record, () => true) + 2 * sizeOf(record, isTable), '恢复');
  for (const { name } of record.tables) {
    const file = tableFile(name);
    const path = join(backup, file);
    const isRight = existsSync(path) && (await sha256Of(path)) === record.files[file]?.sha256;
    if (!isRight) throw new Problem(`${path} 不见了，或者和备份时不一样，可能没有复制完整`);
  }
  const others = Object.fromEntries(
    Object.entries(record.files).filter(([path]) => !isTable(path)),
  );
  // 拷来拷去时，Mac 会在里面放 .DS_Store 和 ._ 开头的文件，所以只看备份里记着的，和它们所在的目录。
  const known = new Set(Object.keys(others));
  for (const file of Object.keys(others)) {
    for (let up = dirname(file); up !== '.'; up = dirname(up)) known.add(up);
  }
  await copyAll(backup, home.incoming, { skip: (path) => !known.has(path), expected: others });
  const incoming = withData(home, home.incoming);
  await createCluster(incoming, SPARE_SOCKET);
  await withPostgres(
    home,
    { directory: incoming.database, socket: SPARE_SOCKET },
    async (config) => {
      await withKysely(config, (db) => migrateExactly(db, record.migrations));
      const client = new pg.Client(config);
      await client.connect();
      try {
        await client.query(SAME_FORMAT);
        const different = differentTables(record.tables, await readTables(client));
        if (different.length > 0) {
          throw new Problem(
            `备份里的数据库和这一版程序认识的结构不一样（${different.join('、')}），可能手工改过，恢复不了`,
          );
        }
        const byName = new Map(record.tables.map((table) => [table.name, table]));
        await fillTables(client, record.tables, {
          lines: (name) => readLinesFrom(join(backup, tableFile(name))),
          digest: (name) => byName.get(name) as Digest,
          onDifferent: (name, before, after) =>
            new Problem(
              `${name} 这张表恢复之后和备份时的不一样（备份 ${before} 行，现在 ${after} 行），没有用它`,
            ),
        });
      } finally {
        await client.end();
      }
    },
  );
}

/** 到了新电脑上要知道的：密钥解不解得开，哪些要重新设。 */
async function describeArrival(
  db: Kysely<Database>,
  incoming: Home,
  record: PortableRecord,
): Promise<string[]> {
  const { locked } = await tryKeys(db, incoming);
  const left = await describeLeftBehind(db, incoming);
  return [
    ...(locked.length > 0
      ? [
          `${locked.map(({ name }) => name).join('、')} 的密钥用备份里的主密钥解不开，原来就用不了，要重新填`,
        ]
      : []),
    ...(left.length > 0
      ? ['换了电脑，下面这些要看一下：', ...left.map((line) => `- ${line}`)]
      : []),
    ...(record.isMove
      ? []
      : ['原来那台电脑上的 studio 还能启动。以后只用一边：两边都用，会各改各的，也会各花各的钱']),
  ];
}

/** 现在的数据里，备份之后提交过的真实任务。读不出来返回 null，例如数据库坏了。 */
export async function readLaterJobs(
  home: Home,
  then: RealJob[],
  /** 调用的人已经停下 studio，拿着锁。 */
  { holdsLock = false } = {},
): Promise<LaterJobs | null> {
  if (!existsSync(home.database)) return { count: 0, cents: 0, free: 0 };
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
  const paid =
    later.count === 0
      ? '备份之后没有提交过要花真钱的任务'
      : `备份之后提交过 ${later.count} 个真实任务，共 ${yuan(later.cents)}（还没有结果的按预计算）。恢复之后，studio 里看不到这些花费和结果，钱不会退`;
  return later.free === 0
    ? paid
    : `${paid}。另外给自己部署的机器交过 ${later.free} 个，不收钱，恢复之后也看不到它们的结果`;
}

/** 备份之后交出去过东西，或者弄不清有没有。 */
export const hasLater = (later: LaterJobs | null) => later === null || later.count + later.free > 0;

export function describeSettled({
  unknown,
  onOwnMachine,
  failed,
  music,
  retried,
}: transitions.Settled): string[] {
  return [
    ...(unknown > 0
      ? [
          `备份里有 ${unknown} 个真实任务还没有交给供应商，备份之后可能已经交过。所以不会自动再交，改成“状态不明”，预算先占着`,
          '恢复之后，请到供应商的控制台看有没有这几个任务，再在“生成记录”里处理：有就填编号，没有就确认没有提交',
        ]
      : []),
    ...(onOwnMachine > 0
      ? [
          `备份里有 ${onOwnMachine} 个任务还没有交给自己部署的机器，备份之后可能已经交过。也不会自动再交，改成“状态不明”。它们不收钱，不用核对：恢复之后在“生成记录”里结束，再生成一次就行`,
        ]
      : []),
    ...(failed > 0
      ? [
          `还有 ${failed} 个在排队的拆剧本、整理提示词或等着它的出图，改成“没有成功”，花费先按预计的记，可以重新来一次`,
        ]
      : []),
    ...(music > 0
      ? [
          `备份里有 ${music} 首歌、配乐或者对歌词的还没有交给自己部署的机器，改成“没有成功”。它们不收钱，要的话在“音乐”页再来一次`,
        ]
      : []),
    ...(retried > 0
      ? [
          `备份里有 ${retried} 张图是供应商太忙停下的，之后可能又试过。处理之前，先到供应商的控制台核对`,
        ]
      : []),
  ];
}

interface RestoreOptions {
  confirm(question: string): Promise<boolean>;
  /** 这一套已经搬走了，主人写明了还是要用它。 */
  isStaying?: boolean;
  say?: (text: string) => void;
  onWait?: OnWait;
}

/**
 * 这一套搬走之后，恢复了就又能启动，两边会各改各的。恢复的是搬走之后做的那一份时可以：是从新电脑又搬回来了。
 */
function requireHere(home: Home, isStaying: boolean, takenAt?: string): void {
  const moved = readMoved(home);
  if (!moved || isStaying || (takenAt !== undefined && takenAt > moved.at)) return;
  throw new Problem(
    `这一套已经搬到别的电脑去了。恢复之后它又能启动，两边都用会各改各的，也会各花各的钱。确定以后用这一套、不用新电脑上的，加上 ${STAY} 再执行一次`,
  );
}

/**
 * 恢复一份备份。先在旁边做好，再说清楚会怎么样，同意之后才停下、换过去。现在的数据挪到一边，不删。恢复的起不
 * 来就自动换回来。
 */
export async function restore(
  home: Home,
  backup: string,
  { confirm, isStaying = false, say = console.log, onWait }: RestoreOptions,
): Promise<{ aside: string | null; state: State | null; notes: string[] }> {
  requireHere(home, isStaying, readBackup(backup).takenAt);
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
            ...describeChange(home, home.incoming),
            `现在的数据不删，挪到 ${aside}`,
          ]
        : describeSettled(prepared.settled)),
      '',
    ].join('\n'),
  );
  // 不同意、按了 Ctrl+C、没有终端可以问，都不留下准备好的那一份，里面有密钥。
  const isAgreed = await confirm('要恢复吗？').catch(async (error) => {
    await discardIncoming(home);
    throw error;
  });
  if (!isAgreed) {
    await discardIncoming(home);
    throw new Problem('没有恢复，现在的数据没有动过');
  }
  return uninterrupted(async () => {
    const { state } = await whileStopped(
      home,
      async () => {
        const last = hasData ? await readLaterJobs(home, prepared.jobs, { holdsLock: true }) : null;
        if (last && later && (last.count !== later.count || last.free !== later.free))
          say(describeLater(last));
        await swapData(home, { aside, keepAside: true });
        await clearMoved(home);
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
    return { aside: hasData ? aside : null, state, notes: prepared.notes };
  });
}

// ---- 换回挪开的一份 ----

/** 恢复或更新时挪开的数据，名字里有挪开的时间。 */
const ASIDE =
  /^data-(?:before-restore|failed-update)-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)\d\d(?:-\d+)?$/;
export const isAside = (home: Home, path: string) =>
  dirname(path) === home.root && ASIDE.test(basename(path));
const describeAsideTime = (path: string) => basename(path).replace(ASIDE, '$1-$2-$3 $4:$5');

/** 有哪些挪开的，新的在前。 */
export const listAsides = (home: Home): string[] =>
  readdirSync(home.root)
    .map((name) => join(home.root, name))
    .filter((path) => isAside(home, path) && existsSync(withData(home, path).database))
    .toSorted((a, b) => (describeAsideTime(a) < describeAsideTime(b) ? 1 : -1));
export const describeAside = (path: string) => `${describeAsideTime(path)} 挪开的  ${path}`;

/**
 * 恢复错了，换回挪开的那一份。直接挪回来，不复制；现在的这一份再挪到一边，所以还能再换过来。
 *
 * 现在的这一份后来交过真实任务的，照恢复备份处理：挪开的那一份里排队的不自动再交。没有交过的，保持原样。
 */
export async function restoreAside(
  home: Home,
  path: string,
  { confirm, isStaying = false, say = console.log, onWait }: RestoreOptions,
): Promise<{ aside: string; state: State | null }> {
  requireHere(home, isStaying);
  if (!existsSync(withData(home, path).database) || !existsSync(withData(home, path).secrets)) {
    throw new Problem(`${path} 里没有完整的数据，换不回去`);
  }
  const aside = freshPath(join(home.root, `data-before-restore-${stampOf()}`));
  say(
    [
      '',
      `要换回 ${describeAsideTime(path)} 挪开的那一份数据。`,
      '在那之后做的内容、花的钱、改的设置和密码，换回之后都看不到了。',
      ...describeChange(home, path),
      `现在的数据不删，挪到 ${aside}，以后还能再换过来`,
      '',
    ].join('\n'),
  );
  if (!(await confirm('要换回去吗？'))) throw new Problem('没有换，现在的数据没有动过');
  return uninterrupted(async () => {
    const { state } = await whileStopped(
      home,
      async () => {
        const jobs = await readAside(home, path);
        const later = await readLaterJobs(home, jobs, { holdsLock: true });
        if (hasLater(later)) {
          say(describeLater(later));
          const lines = await withAside(home, path, async (db) => {
            const agent = await describeAgentMoney(db, '恢复时');
            const settled = await transitions.settleRestored(db, describeAsideTime(path));
            return [...describeSettled(settled), ...agent];
          });
          for (const line of lines) say(line);
        }
        await swapData(home, { aside, keepAside: true, from: path });
        await clearMoved(home);
      },
      onWait ? { onWait } : undefined,
      // 换回的起不来，再换过来，两份都留着。
      () => swapData(home, { aside: path, keepAside: true, from: aside }),
    );
    return { aside, state };
  });
}

const withAside = <T>(home: Home, path: string, use: (db: Kysely<Database>) => Promise<T>) =>
  withPostgres(home, { directory: withData(home, path).database, socket: SPARE_SOCKET }, (config) =>
    withKysely(config, use),
  );

/** 里面的真实任务。顺便核对打得开、不比现在的程序新。 */
const readAside = (home: Home, path: string): Promise<RealJob[]> =>
  withAside(home, path, async (db) => {
    if ((await findUnknownMigrations(db)).length > 0) {
      throw new Problem(
        '这一份数据比现在的程序新，换回去也打不开。请先更新 studio，再换。现在的数据没有动过',
      );
    }
    return readRealJobs(db);
  });

/** 刚装好、还没有数据时，直接用一份备份里的。安装时用，调用的人拿着锁。 */
export async function restoreFresh(
  home: Home,
  backup: string,
  { say = console.log }: { say?: (text: string) => void } = {},
): Promise<string[]> {
  if (existsSync(home.data)) {
    throw new Problem(
      isPackaged(home) && !currentVersion(home)
        ? `${home.root} 里已经有数据了。多半是上次已经恢复好，只差最后一步就被打断：不加 --from-backup，再执行一次 sh install.sh 就行`
        : `${home.root} 里已经有数据了。要换成备份里的，执行 gfs restore "${backup}"`,
    );
  }
  say('核对备份，恢复作品');
  const { takenAt, works, settled, notes } = await prepareIncoming(home, backup, { settle: true });
  await swapData(home, {
    aside: freshPath(join(home.root, `data-before-restore-${stampOf()}`)),
    keepAside: true,
  });
  return [
    `恢复好了，是 ${describeTime(takenAt)} 的样子，有 ${works} 部作品。每张表的条数和内容、每个文件都核对过。${
      needsSignIn(home)
        ? '用原来的用户名和密码登录'
        : `和原来一样，网页不用登录：${WHO_CAN_USE}：gfs login on`
    }`,
    ...describeSettled(settled),
    ...notes,
  ];
}

/** 只写了名字的，先当作备份，再当作挪开的数据。 */
export function backupPathOf(home: Home, given: string): string {
  if (given.includes('/') || existsSync(given)) return resolve(given);
  const aside = join(home.root, given);
  return isAside(home, aside) && existsSync(aside) ? aside : join(home.backups, given);
}
