import { join } from 'node:path';
import type pg from 'pg';
import { listFiles } from '../../apps/cli/src/copy.ts';
import { sha256Of } from '../../apps/cli/src/download.ts';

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
