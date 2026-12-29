import { constants, existsSync, readdirSync } from 'node:fs';
import { access, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { type Database, readAppliedMigrations } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { withKysely } from './accounts.ts';
import { copyAll, listFiles, removeAll, requireSpace, sizeOfAll } from './copy.ts';
import { readIfExists, replaceFile, syncDirectory } from './files.ts';
import type { Home } from './home.ts';
import { freshPath, stampOf } from './pending.ts';
import { withPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { currentPlatform } from './tools.ts';
import { programVersion } from './version.ts';

const RECORD = 'backup.json';
/** 更新时自动做的备份留最近几份。 */
const AUTOMATIC_KEPT = 3;

const recordSchema = z.object({
  /** 备份的写法。以后换了写法就加 1。 */
  format: z.literal(1),
  takenAt: z.iso.datetime(),
  /** 更新时自动做的。只有这种会自动删掉旧的。 */
  automatic: z.boolean(),
  /** 做备份的那一版程序。 */
  version: z.string(),
  platform: z.string(),
  /** PostgreSQL 的大版本，例如 18。 */
  postgres: z.string(),
  migrations: z.array(z.string()),
  works: z.number(),
  files: z.record(z.string(), z.object({ bytes: z.number(), sha256: z.string() })),
});
export type BackupRecord = z.infer<typeof recordSchema>;

/** 数据里有哪些不用备份：小图随时能重做，另外两个只在运行时有意义。 */
export const isDisposable = (path: string) =>
  /^media\/\.[^/]+(\/|$)/.test(path) ||
  path === 'db/postmaster.pid' ||
  path === 'db/postmaster.opts';
/** 图片和视频写好之后不再改，只会整个删掉。 */
export const isMedia = (path: string) => path.startsWith('media/');

export const postgresMajorOf = async (database: string) =>
  (await readFile(join(database, 'PG_VERSION'), 'utf8')).trim();

export async function countWorks(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ count: number }>`select count(*)::int as count from works`.execute(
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

/**
 * 把 data 完整地复制一份，每个文件都核对过才算成功。没有做完的叫别的名字，不会被当成好的。调用的人要先停下，
 * 并且拿着锁。
 */
export async function createBackup(
  home: Home,
  { to, automatic = false }: { to?: string | undefined; automatic?: boolean } = {},
): Promise<Backup> {
  await checkBackupPlace(home, { to, automatic });
  const parent = to ?? home.backups;
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const takenAt = new Date();
  const target = freshPath(join(parent, `studio-${stampOf(takenAt)}`));
  // 启动一次再好好停下：上次可能是断电停的，要先恢复好，复制出来的才是完整的。
  const facts = await withPostgres(home, {}, (config) =>
    withKysely(config, async (db) => ({
      migrations: await readAppliedMigrations(db),
      works: await countWorks(db),
      missing: (await findMissingMedia(db, home.media)).length,
    })),
  );
  // 上次被强行结束时留下的半份。别处的不碰，可能是另一套 studio 正在做的。
  if (parent === home.backups) await removeUnfinished(parent);
  const unfinished = `${target}.unfinished`;
  try {
    const list = await copyAll(home.data, unfinished, {
      skip: isDisposable,
      // 自动做的和数据在同一个磁盘上，图片和视频不用再占一份。主人自己做的要能单独留着，所以真的复制。
      share: (path) => automatic && isMedia(path),
    });
    const record: BackupRecord = {
      format: 1,
      takenAt: takenAt.toISOString(),
      automatic,
      version: programVersion(),
      platform: currentPlatform(),
      postgres: await postgresMajorOf(home.database),
      migrations: facts.migrations,
      works: facts.works,
      files: list,
    };
    replaceFile(join(unfinished, RECORD), `${JSON.stringify(record, null, 1)}\n`);
    await rename(unfinished, target);
    syncDirectory(parent);
    return { path: target, record, missing: facts.missing };
  } catch (error) {
    await removeAll(unfinished);
    throw error;
  }
}

async function removeUnfinished(parent: string): Promise<void> {
  for (const name of readdirSync(parent)) {
    if (/^studio-\d{8}-\d{6}(-\d+)?\.unfinished$/.test(name)) await removeAll(join(parent, name));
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
  if (typeof format === 'number' && format > 1) {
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
  `${describeTime(record.takenAt)}  ${record.works} 部作品  ${record.automatic ? '更新时自动做的' : '自己做的'}  ${path}`;

export const isInBackups = (home: Home, path: string) =>
  dirname(resolve(path)) === home.backups && basename(path) !== '';
