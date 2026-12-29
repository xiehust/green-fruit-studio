import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { listFiles } from '../../apps/cli/src/copy.ts';
import { sha256Of } from '../../apps/cli/src/download.ts';
import { createTestDatabase } from './database.ts';
import { freePort } from './ports.ts';
import { postgresEnv } from './postgres.ts';

const FIXTURE = join(import.meta.dirname, '../fixtures/studio-0010');
export const SECRETS_KEY = 'ab'.repeat(32);

/** 一个像从 git 下载的旧代码目录：有 .env、放迁移的目录和媒体目录。连着的数据库由测试决定。 */
export async function makeOldDirectory(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  env: Record<string, string> = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'gf-old-'));
  await mkdir(join(directory, 'packages/db/src/migrations'), { recursive: true });
  await mkdir(join(directory, 'media/.tmp'), { recursive: true });
  const all = {
    ...postgresEnv(database.connection),
    SESSION_SECRET: 'old-session-secret-'.repeat(3),
    SECRETS_KEY,
    PORT: String(await freePort()),
    ...env,
  };
  const lines = Object.entries(all).map(([name, value]) => `${name}=${value}\n`);
  await writeFile(join(directory, '.env'), lines.join(''));
  /** 每次都另外连，用完就断开：还有别的程序连着时，不让搬。 */
  async function query(sql: string): Promise<pg.QueryResultRow[]> {
    const client = new pg.Client(database.connection);
    await client.connect();
    try {
      return (await client.query(sql)).rows;
    } finally {
      await client.end();
    }
  }
  return { directory, media: join(directory, 'media'), port: Number(all.PORT), query, ...database };
}

/** 那份旧数据库导出的内容，可以整个执行。 */
export const readDump = () =>
  text(createReadStream(join(FIXTURE, 'dump.sql.gz')).pipe(createGunzip()));

/** 停在迁移 0010 的那份旧数据，见 test/fixtures/studio-0010。 */
export async function makeStudio0010(env?: Record<string, string>) {
  const database = await createTestDatabase({ migrated: false });
  const old = await makeOldDirectory(database, env);
  await old.query(await readDump());
  for (const id of (await listFiles(join(FIXTURE, 'media'))).files) {
    await writeFile(join(old.media, id), await readFile(join(FIXTURE, 'media', id)));
  }
  const others = JSON.parse(await readFile(join(FIXTURE, 'others.json'), 'utf8')) as object;
  for (const [id, bytes] of Object.entries(others) as [string, number][]) {
    await writeFile(join(old.media, id), Buffer.alloc(bytes, id));
  }
  return old;
}
export type OldStudio = Awaited<ReturnType<typeof makeStudio0010>>;

/** 每张表的每一行，按内容排好，可以直接比较。只看 columns 里的列，默认全部。 */
export async function dumpTables(
  query: (sql: string) => Promise<pg.QueryResultRow[]>,
  columns?: Record<string, string[]>,
) {
  const found = (await query(`
    select table_name as name, array_agg(column_name::text order by ordinal_position) as columns
    from information_schema.columns
    where table_schema = 'public' and table_name not like 'kysely%'
    group by table_name order by table_name`)) as { name: string; columns: string[] }[];
  const tables: Record<string, string[]> = {};
  const seen: Record<string, string[]> = {};
  for (const table of found) {
    const wanted = columns ? columns[table.name] : table.columns;
    if (!wanted) continue;
    seen[table.name] = wanted;
    const list = wanted.map((name) => `"${name}"`).join(', ');
    const rows = await query(
      `select row_to_json(picked)::text as line from (select ${list} from public."${table.name}") picked`,
    );
    tables[table.name] = rows.map((row) => row.line as string).toSorted();
  }
  return { tables, columns: seen };
}

/** 目录里每个文件的校验值。 */
export async function dumpFiles(directory: string, skip?: (path: string) => boolean) {
  const { files } = await listFiles(directory, skip);
  return Object.fromEntries(
    await Promise.all(files.map(async (path) => [path, await sha256Of(join(directory, path))])),
  ) as Record<string, string>;
}
