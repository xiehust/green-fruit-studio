import { constants, existsSync, readdirSync } from 'node:fs';
import { access, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { type Database, readAppliedMigrations } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { z } from 'zod';
import { withKysely } from './accounts.ts';
import { copyAll, type FileList, listFiles, removeAll, requireSpace, sizeOfAll } from './copy.ts';
import { sha256Of } from './download.ts';
import { readIfExists, replaceFile, syncDirectory } from './files.ts';
import type { Home } from './home.ts';
import { markMoved, readMoved } from './moved.ts';
import { freshPath, stampOf } from './pending.ts';
import { withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import {
  digestOf,
  digestOfLines,
  isSame,
  readLines,
  readLinesFrom,
  readTables,
  refuseSequences,
  SAME_FORMAT,
  writeLinesTo,
} from './tables.ts';
import { currentPlatform } from './tools.ts';
import { programVersion } from './version.ts';

const RECORD = 'backup.json';
/** 更新时自动做的备份留最近几份。 */
const AUTOMATIC_KEPT = 3;

const common = {
  takenAt: z.iso.datetime(),
  /** 更新时自动做的。只有这种会自动删掉旧的。 */
  automatic: z.boolean(),
  /** 做备份的那一版程序。 */
  version: z.string(),
  platform: z.string(),
  migrations: z.array(z.string()),
  works: z.number(),
  files: z.record(z.string(), z.object({ bytes: z.number(), sha256: z.string() })),
};
/** format 是备份的写法，以后换了写法就加 1。 */
const recordSchema = z.discriminatedUnion('format', [
  /** 直接复制数据库的文件，快，但只能在同一种系统上恢复。 */
  z.object({ format: z.literal(1), ...common, postgres: z.string() }),
  /** 数据库按表写成一行一行的文字，哪种系统都能恢复。 */
  z.object({
    format: z.literal(2),
    ...common,
    /** 每张表的结构、条数和内容的校验值。内容在 tables/<表名>.jsonl。 */
    tables: z.array(
      z.object({ name: z.string(), columns: z.string(), count: z.number(), digest: z.string() }),
    ),
    /** 做完之后，原来那一套就锁住了，见 moved.ts。 */
    isMove: z.boolean(),
  }),
]);
const NEWEST_FORMAT = 2;
export type BackupRecord = z.infer<typeof recordSchema>;
export type PortableRecord = Extract<BackupRecord, { format: 2 }>;

export const tableFile = (name: string) => `tables/${name}.jsonl`;
/** 换一种系统就不能用的，只有数据库的文件。以后 data 里多了别的，会自己带上。 */
const isDatabase = (path: string) => path === 'db' || path.startsWith('db/');

/** 数据里有哪些不用备份：小图随时能重做，另外两个只在运行时有意义。 */
export const isDisposable = (path: string) =>
  /^media\/\.[^/]+(\/|$)/.test(path) ||
  path === 'db/postmaster.pid' ||
  path === 'db/postmaster.opts';
/** 图片和视频写好之后不再改，只会整个删掉。 */
export const isMedia = (path: string) => path.startsWith('media/');

export const postgresMajorOf = async (database: string) =>
  (await readFile(join(database, 'PG_VERSION'), 'utf8')).trim();

/** 归档的也算，删掉了、只剩名字的不算。旧的数据库没有这一列，所以这样读。 */
export async function countWorks(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ count: number }>`
    select count(*)::int as count from works where to_jsonb(works) ->> 'deleted_at' is null`.execute(
    db,
  );
  return rows[0]?.count ?? 0;
}

/** 有记录、磁盘上却找不到，或者大小不对的文件。 */
export async function findMissingMedia(db: Kysely<Database>, media: string): Promise<string[]> {
  const { rows } = await sql<{ id: string; bytes: string | null }>`
    select id, byte_size::text as bytes from media_files
    union all select media_id, null from received_results where media_id is not null
  `.execute(db);
  const missing: string[] = [];
  for (const { id, bytes } of rows) {
    const size = await stat(join(media, id)).then(
      (found) => found.size,
      () => null,
    );
    if (size === null || (bytes !== null && size !== Number(bytes))) missing.push(id);
  }
  return missing;
}

export interface Backup {
  path: string;
  record: BackupRecord;
  /** 有记录、却早就找不到的图片和视频，几个。 */
  missing: number;
}

/** 放备份的目录行不行、放不放得下。先查好再停下 studio，不然停了才发现做不成。 */
export async function checkBackupPlace(
  home: Home,
  { to, automatic = false }: { to?: string | undefined; automatic?: boolean } = {},
): Promise<void> {
  const parent = to ?? home.backups;
  if (!isAbsolute(parent)) throw new Error('要写完整的路径');
  if (!relative(home.data, resolve(parent)).startsWith('..')) {
    throw new Problem('备份不能放在 data 里面，请换一个目录');
  }
  // 还没有建的，看已经有的那一层。
  let existing = resolve(parent);
  while (!existsSync(existing)) existing = dirname(existing);
  const isUsable =
    (await stat(existing)).isDirectory() &&
    (await access(existing, constants.W_OK).then(
      () => true,
      () => false,
    ));
  if (!isUsable) throw new Problem(`建不了目录 ${parent}：${existing} 不是目录，或者没有权限写`);
  // 正在运行时，数据库随时会删掉用完的文件，所以找不到的不算。
  const { files } = await listFiles(home.data, isDisposable);
  const copied = automatic ? files.filter((path) => !isMedia(path)) : files;
  requireSpace(existing, await sizeOfAll(home.data, copied), '做备份');
}

/** 还没有做完的真实任务：没有交上去的，和供应商或者自己部署的机器正在做的。 */
export async function countUnfinished(db: Kysely<Database>) {
  const { rows } = await sql<{ waiting: number; sent: number; shelved: number }>`
    select count(*) filter (where status = 'queued')::int as waiting,
      count(*) filter (where status <> 'queued')::int as sent,
      -- 作品归档了，不会自己交上去。
      count(*) filter (where status = 'queued' and exists (
        select from works where works.id = jobs.work_id
          and to_jsonb(works) ->> 'archived_at' is not null))::int as shelved
    from jobs where not simulated and status in ('queued', 'submitting', 'submitted', 'downloading')
  `.execute(db);
  return rows[0] ?? { waiting: 0, sent: 0, shelved: 0 };
}

/** 带到别的电脑上之后，两边都可能去交、去取，所以有没做完的就不能做。 */
export async function refuseUnfinishedJobs(db: Kysely<Database>): Promise<void> {
  const { waiting, sent, shelved } = await countUnfinished(db);
  if (waiting + sent === 0) return;
  throw new Problem(
    [
      `还有 ${waiting + sent} 个真实任务没有做完，现在不能带到别的电脑上：两边都会去交、去取结果，可能重复花钱。请先打开网页，在“生成记录”里处理：`,
      ...(waiting > 0 ? [`- ${waiting} 个还没有交上去：取消，或者等它们交上去、做完`] : []),
      ...(shelved > 0
        ? [
            `  其中 ${shelved} 个在归档了的作品里，不会自己交上去。在“已归档”里打开那部作品，到“生成记录”里取消`,
          ]
        : []),
      ...(sent > 0 ? [`- ${sent} 个已经交上去了：等它们做完。批量的最多要等 72 小时`] : []),
    ].join('\n'),
  );
}

export interface BackupOptions {
  to?: string | undefined;
  automatic?: boolean;
  /** 换一种系统也能恢复的。move：做完之后要搬走，原来这一套不再用。 */
  portable?: 'copy' | 'move' | undefined;
}

/**
 * 把 data 完整地复制一份，每个文件都核对过才算成功。没有做完的叫别的名字，不会被当成好的。调用的人要先停下，
 * 并且拿着锁。
 */
export async function createBackup(
  home: Home,
  { to, automatic = false, portable }: BackupOptions = {},
): Promise<Backup> {
  await checkBackupPlace(home, { to, automatic });
  const parent = to ?? home.backups;
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const takenAt = new Date();
  const target = freshPath(
    join(parent, `studio-${portable ? 'portable-' : ''}${stampOf(takenAt)}`),
  );
  // 上次被强行结束时留下的半份。别处的不碰，可能是另一套 studio 正在做的。
  if (parent === home.backups) await removeUnfinished(parent);
  const unfinished = `${target}.unfinished`;
  try {
    // 启动一次再好好停下：上次可能是断电停的，要先恢复好，复制出来的才是完整的。
    const { missing, tables, ...facts } = await withPostgres(home, {}, async (config) => ({
      ...(await withKysely(config, async (db) => {
        if (portable) await refuseUnfinishedJobs(db);
        return {
          migrations: await readAppliedMigrations(db),
          works: await countWorks(db),
          missing: (await findMissingMedia(db, home.media)).length,
        };
      })),
      tables: portable ? await exportTables(config, unfinished) : null,
    }));
    const list = await copyAll(home.data, unfinished, {
      skip: (path) => isDisposable(path) || (tables !== null && isDatabase(path)),
      // 自动做的和数据在同一个磁盘上，图片和视频不用再占一份。主人自己做的要能单独留着，所以真的复制。
      share: (path) => automatic && isMedia(path),
    });
    const same = {
      takenAt: takenAt.toISOString(),
      automatic,
      version: programVersion(),
      platform: currentPlatform(),
      ...facts,
    };
    const record: BackupRecord = tables
      ? {
          format: 2,
          ...same,
          tables: tables.list,
          isMove: portable === 'move',
          files: { ...list, ...tables.files },
        }
      : { format: 1, ...same, postgres: await postgresMajorOf(home.database), files: list };
    replaceFile(join(unfinished, RECORD), `${JSON.stringify(record, null, 1)}\n`);
    await rename(unfinished, target);
    syncDirectory(parent);
    // 已经搬走的又做了一份，也算那之前的：恢复它，和直接启动这一套是一回事。见 restore.ts 的 requireHere。
    const moved = readMoved(home);
    if (moved) markMoved(home, { ...moved, at: new Date().toISOString() });
    return { path: target, record, missing };
  } catch (error) {
    await removeAll(unfinished);
    throw error;
  }
}

/** 每张表写成一个文件，写完再从文件里读一遍，和数据库里的核对。 */
async function exportTables(config: pg.PoolConfig, directory: string) {
  await mkdir(join(directory, 'tables'), { recursive: true, mode: 0o700 });
  const client = new pg.Client(config);
  await client.connect();
  const list: PortableRecord['tables'] = [];
  const files: FileList = {};
  try {
    await client.query('begin transaction isolation level repeatable read, read only');
    await client.query(SAME_FORMAT);
    await refuseSequences(client);
    for (const table of await readTables(client)) {
      const file = tableFile(table.name);
      const path = join(directory, file);
      await writeLinesTo(path, readLines(client, table.name));
      const digest = await digestOf(client, table.name);
      if (!isSame(digest, await digestOfLines(readLinesFrom(path)))) {
        throw new Problem(`${table.name} 这张表写出来之后和数据库里的不一样，磁盘可能有问题`);
      }
      list.push({ ...table, ...digest });
      files[file] = { bytes: (await stat(path)).size, sha256: await sha256Of(path) };
    }
    await client.query('commit');
  } finally {
    await client.end();
  }
  syncDirectory(join(directory, 'tables'));
  return { list, files };
}

async function removeUnfinished(parent: string): Promise<void> {
  for (const name of readdirSync(parent)) {
    if (/^studio-(portable-)?\d{8}-\d{6}(-\d+)?\.unfinished$/.test(name))
      await removeAll(join(parent, name));
  }
}

/** 读一份备份的说明。不是备份就说明。 */
export function readBackup(path: string): BackupRecord {
  const content = readIfExists(join(path, RECORD));
  if (content === null) {
    const hint = path.endsWith('.unfinished') ? '它没有做完' : `里面没有 ${RECORD}`;
    throw new Problem(`${path} 不是 studio 的备份，${hint}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Problem(`${path} 的 ${RECORD} 坏了，读不出来`);
  }
  const { format } = parsed as { format?: unknown };
  if (typeof format === 'number' && format > NEWEST_FORMAT) {
    throw new Problem('这份备份是更新的程序做的，这一版看不懂。请先更新 studio，再恢复');
  }
  const checked = recordSchema.safeParse(parsed);
  if (!checked.success) throw new Problem(`${path} 的 ${RECORD} 不完整，可能被改过`);
  return checked.data;
}

/** 安装目录里的全部备份，新的在前。看不懂的跳过。 */
export function listBackups(home: Home): { path: string; record: BackupRecord }[] {
  if (!existsSync(home.backups)) return [];
  return readdirSync(home.backups)
    .flatMap((name) => {
      const path = join(home.backups, name);
      try {
        return [{ path, record: readBackup(path) }];
      } catch {
        return [];
      }
    })
    .toSorted((a, b) => (a.record.takenAt < b.record.takenAt ? 1 : -1));
}

/** 删掉多出来的自动备份。主人自己做的一份也不动。 */
export async function removeOldBackups(home: Home): Promise<void> {
  const old = listBackups(home).filter(({ record }) => record.automatic);
  for (const { path } of old.slice(AUTOMATIC_KEPT)) await removeAll(path);
}

/** 按这台机器的时间写，例如 2026-12-29 15:30。 */
export function describeTime(iso: string): string {
  const time = new Date(iso);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

export const describeBackup = ({ path, record }: { path: string; record: BackupRecord }) =>
  `${describeTime(record.takenAt)}  ${record.works} 部作品  ${describeKind(record)}  ${path}`;
const describeKind = (record: BackupRecord) => {
  if (record.format === 2) return record.isMove ? '搬走时做的，哪种电脑都能用' : '哪种电脑都能用';
  return record.automatic ? '更新时自动做的' : '自己做的';
};

export const isInBackups = (home: Home, path: string) =>
  dirname(resolve(path)) === home.backups && basename(path) !== '';
