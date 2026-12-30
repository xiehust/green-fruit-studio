import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { Problem } from './problem.ts';

/*
 * 把数据库里的内容一行一行原样搬到另一个数据库，不管两边是不是同一种系统。从 Docker 版搬过来和换电脑用的是同一
 * 份。有哪些表、哪些列都问数据库，所以加了新表不用改这里。
 */

const quote = pg.escapeIdentifier;

/** 两边都用同样的写法，写出来的文字才能直接比较，也才能原样写回去。 */
export const SAME_FORMAT = `set timezone = 'UTC'; set datestyle = 'ISO, YMD'; set intervalstyle = 'postgres';
  set bytea_output = 'hex'; set extra_float_digits = 1; set search_path = public`;

export interface Table {
  name: string;
  /** 每一列的名字和类型，按先后。两边一样才能搬。 */
  columns: string;
}

export async function readTables(client: pg.Client): Promise<Table[]> {
  const { rows } = await client.query<Table>(`
    select relation.relname as name,
      string_agg(attribute.attname || ' ' || format_type(attribute.atttypid, attribute.atttypmod)
        || case when attribute.attnotnull then ' not null' else '' end, ', '
        order by attribute.attnum) as columns
    from pg_class relation
      join pg_attribute attribute on attribute.attrelid = relation.oid
        and attribute.attnum > 0 and not attribute.attisdropped
    where relation.relnamespace = 'public'::regnamespace and relation.relkind in ('r', 'p')
      and relation.relname not in ('kysely_migration', 'kysely_migration_lock')
    group by relation.relname order by relation.relname collate "C"`);
  return rows;
}

/** 结构不一样的表。 */
export function differentTables(one: Table[], other: Table[]): string[] {
  const without = (list: Table[], from: Table[]) =>
    list.filter(
      ({ name, columns }) => !from.some((each) => each.name === name && each.columns === columns),
    );
  const names = [...without(one, other), ...without(other, one)].map(({ name }) => name);
  return [...new Set(names)];
}

/** 条数，和全部内容的校验值。行的先后不影响。 */
export interface Digest {
  count: number;
  digest: string;
}
export async function digestOf(client: pg.Client, table: string): Promise<Digest> {
  const { rows } = await client.query<Digest>(`
    select count(*)::int as count,
      coalesce(md5(string_agg(line, '' order by line collate "C")), '') as digest
    from (select md5(${quote(table)}::text) as line from ${quote(table)}) lines`);
  return rows[0] as Digest;
}

const md5 = (text: string) => createHash('md5').update(text).digest('hex');

/** 和 digestOf 算出来的一样，只是内容不在数据库里。 */
export async function digestOfLines(lines: AsyncIterable<string>): Promise<Digest> {
  const each: string[] = [];
  for await (const line of lines) each.push(md5(line));
  return { count: each.length, digest: each.length === 0 ? '' : md5(each.toSorted().join('')) };
}

export const isSame = (one: Digest, other: Digest) =>
  one.count === other.count && one.digest === other.digest;

/** 一次读这么多行。有的行里存着还没有保存好的整段配音，所以不能太多。 */
const ROWS_AT_ONCE = 100;

/** 一张表的每一行，用 PostgreSQL 自己的文字写法，每种类型都不会变样。要在事务里用。 */
export async function* readLines(client: pg.Client, table: string): AsyncGenerator<string> {
  const name = quote(table);
  await client.query(
    `declare lines no scroll cursor for select ${name}::text as line from ${name}`,
  );
  while (true) {
    const { rows } = await client.query<{ line: string }>(`fetch ${ROWS_AT_ONCE} from lines`);
    if (rows.length === 0) break;
    for (const { line } of rows) yield line;
  }
  await client.query('close lines');
}

/** 数据库自己算出来的列不能写，写好别的它会再算一遍；算得对不对，由整张表的校验值核对。 */
async function writableColumns(client: pg.Client, table: string): Promise<string> {
  const { rows } = await client.query<{ name: string }>(
    `select attname as name from pg_attribute
     where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''
     order by attnum`,
    [quote(table)],
  );
  return rows.map(({ name }) => quote(name)).join(', ');
}

async function writeLines(client: pg.Client, table: string, lines: AsyncIterable<string>) {
  const name = quote(table);
  const columns = await writableColumns(client, table);
  const write = (batch: string[]) =>
    client.query(
      `insert into ${name} (${columns}) overriding system value
         select ${columns} from unnest($1::${name}[])`,
      [batch],
    );
  let batch: string[] = [];
  for await (const line of lines) {
    batch.push(line);
    if (batch.length < ROWS_AT_ONCE) continue;
    await write(batch);
    batch = [];
  }
  if (batch.length > 0) await write(batch);
}

/**
 * 把每张表的内容写进一个刚建好、结构一样的数据库，逐表核对，在一次事务里。lines 给出一张表的每一行，digest 是它
 * 应该有的条数和校验值。返回一共几行。
 */
export async function fillTables(
  client: pg.Client,
  tables: Table[],
  {
    lines,
    digest,
    onDifferent,
  }: {
    lines: (table: string) => AsyncIterable<string>;
    digest: (table: string) => Digest | Promise<Digest>;
    /** 搬过去之后和原来的不一样时怎么说。 */
    onDifferent: (table: string, before: number, after: number) => Problem;
  },
): Promise<number> {
  await client.query('begin');
  // 照原样写进去：原来那边已经检查过的，不再检查一遍，也不触发“写入后不能改”。只对这个连接有效。
  await client.query('set local session_replication_role = replica');
  // 建表时自带了几行，要换成原来的。
  await client.query(`truncate ${tables.map(({ name }) => quote(name)).join(', ')}`);
  let total = 0;
  for (const { name } of tables) {
    await writeLines(client, name, lines(name));
    const [before, after] = [await digest(name), await digestOf(client, name)];
    if (!isSame(before, after)) throw onDifferent(name, before.count, after.count);
    total += after.count;
  }
  await client.query('commit');
  return total;
}

/**
 * 自动编号的计数。现在的表都用 uuid，一个也没有。以后有了，只搬内容会让新的编号和原来的撞上，所以先停下，不能悄
 * 悄漏掉。
 */
export async function refuseSequences(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ name: string }>(
    `select sequencename as name from pg_sequences where schemaname = 'public'`,
  );
  if (rows.length === 0) return;
  throw new Problem(
    `数据库里有自动编号（${rows.map(({ name }) => name).join('、')}），这一版还不会搬。请更新 studio 再试`,
  );
}

// ---- 写成文件 ----

/** 一行一个 JSON 字符串：内容里有换行也不会断开。 */
export async function writeLinesTo(path: string, lines: AsyncIterable<string>): Promise<void> {
  await pipeline(
    async function* () {
      for await (const line of lines) yield `${JSON.stringify(line)}\n`;
    },
    createWriteStream(path, { mode: 0o600, flags: 'wx', flush: true }),
  );
}

/** 只认 \n。readline 把 U+2028 之类的也当作换行，而 JSON 里可以直接写它们。 */
export async function* readLinesFrom(path: string): AsyncGenerator<string> {
  let rest: string[] = [];
  for await (const chunk of createReadStream(path, 'utf8') as AsyncIterable<string>) {
    const [first = '', ...others] = chunk.split('\n');
    rest.push(first);
    for (const next of others) {
      yield JSON.parse(rest.join('')) as string;
      rest = [next];
    }
  }
  if (rest.join('') !== '') throw new Error(`${path} 的最后一行没有写完`);
}
