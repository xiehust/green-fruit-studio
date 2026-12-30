import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { Problem } from '../src/problem.ts';
import {
  differentTables,
  digestOf,
  digestOfLines,
  fillTables,
  readLines,
  readLinesFrom,
  readTables,
  refuseSequences,
  SAME_FORMAT,
  writeLinesTo,
} from '../src/tables.ts';

let directory: string;
let from: pg.Client;
let to: pg.Client;
let close: () => Promise<void>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gf-tables-'));
  const databases = [
    await createTestDatabase({ migrated: false }),
    await createTestDatabase({ migrated: false }),
  ];
  const clients = databases.map(({ connection }) => new pg.Client(connection));
  for (const client of clients) {
    await client.connect();
    await client.query(SAME_FORMAT);
  }
  [from, to] = clients as [pg.Client, pg.Client];
  close = async () => {
    for (const client of clients) await client.end();
    for (const { pool } of databases) await pool.end();
  };
});
afterEach(async () => {
  await close();
  await rm(directory, { recursive: true });
});

const wrong = (table: string, before: number, after: number) =>
  new Problem(`${table} ${before} ${after}`);

/** 以后的表可能会用到的写法：自己算的列、别的表、不能改的触发器，还有各种类型。 */
const SCHEMA = `
  create table songs (id uuid primary key default uuidv7(), name text not null);
  create table "Final cuts" (
    id int primary key,
    settings jsonb,
    song_id uuid generated always as ((settings ->> 'song')::uuid) stored references songs (id),
    lines text[],
    sound bytea,
    share double precision,
    at timestamptz,
    lasts interval,
    note text
  );
  create table empty (id int);
  create function never() returns trigger language plpgsql as $$ begin raise 'no'; end $$;
  create trigger never before insert or update on "Final cuts" for each row execute function never();
  insert into songs (name) values ('建表时自带的一行');`;

test('经过文件搬到另一个数据库：每种类型、自己算的列、奇怪的字符都一样，触发器不会拦', async () => {
  for (const client of [from, to]) await client.query(SCHEMA);
  await from.query('set session_replication_role = replica');
  await from.query(`update songs set name = $1`, ['换行\n、\r、\u2028、"引号"、\\反斜杠、😀']);
  await from.query(
    `insert into "Final cuts" (id, settings, lines, sound, share, at, lasts, note)
     select n, jsonb_build_object('song', (select id from songs), 'b', 1.50, 'n', n),
       array['a,b', null, '{"x"}', ''], decode(repeat('00ff5c0a', 1000), 'hex'), 0.1 + 0.2,
       '2026-12-29 23:59:59.123456+08', '1 day 02:03:04.5', case when n % 2 = 0 then '' end
     from generate_series(1, 250) n`,
  );
  const tables = await readTables(from);
  expect(tables.map(({ name }) => name)).toEqual(['Final cuts', 'empty', 'songs']);
  expect(differentTables(tables, await readTables(to))).toEqual([]);

  const digests = new Map<string, Awaited<ReturnType<typeof digestOf>>>();
  const pathOf = (name: string) => join(directory, `${name}.jsonl`);
  await from.query('begin');
  for (const { name } of tables) {
    await writeLinesTo(pathOf(name), readLines(from, name));
    const digest = await digestOf(from, name);
    expect(await digestOfLines(readLinesFrom(pathOf(name))), name).toEqual(digest);
    digests.set(name, digest);
  }
  await from.query('commit');
  const fill = () =>
    fillTables(to, tables, {
      lines: (name) => readLinesFrom(pathOf(name)),
      digest: (name) => digests.get(name) as NonNullable<ReturnType<typeof digests.get>>,
      onDifferent: wrong,
    });
  expect(await fill()).toBe(251);
  const all = async (client: pg.Client) => [
    (await client.query('select * from "Final cuts" order by id')).rows,
    (await client.query('select * from songs')).rows,
  ];
  expect(await all(to)).toEqual(await all(from));
  // 照原样写完之后，触发器还在。
  await expect(to.query('update "Final cuts" set note = null')).rejects.toThrow('no');

  // 少了一行，多了一行，都看得出来，什么都不留下。
  await appendFile(pathOf('songs'), '"(01a2c20f-9c72-70bc-a372-152f52972dfe,多出来的)"\n');
  await expect(fill()).rejects.toThrow('songs 1 2');
  await to.query('rollback');
  expect(await all(to)).toEqual(await all(from));
  await appendFile(pathOf('songs'), '"(01a2c20f');
  await expect(fill()).rejects.toThrow('没有写完');
});

test('结构不一样的说得出是哪张表；有自动编号的先停下，不悄悄漏掉', async () => {
  await from.query('create table a (id int, note text); create table b (id int)');
  await to.query('create table a (id int, note text not null); create table c (id int)');
  expect(differentTables(await readTables(from), await readTables(to))).toEqual(['a', 'b', 'c']);
  await refuseSequences(from);
  await from.query('create table numbered (id int generated always as identity)');
  await expect(refuseSequences(from)).rejects.toThrow('自动编号（numbered_id_seq）');
});
