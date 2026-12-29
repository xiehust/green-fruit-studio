import { closeSync, cpSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { gfs, pidsOf, processesOf } from '../../../test/support/gfs.ts';
import { freeBytes } from '../src/files.ts';
import { homeAt } from '../src/home.ts';
import { connectionOf } from '../src/postgres.ts';
import { readState } from '../src/state.ts';

/**
 * 在一块很小的磁盘上走一遍，由 disk-full.test.ts 启动，结果写成 JSON。磁盘只在这个进程自己的空间里看得到，
 * 所以要在这里面做完。
 */
const [template = '', disk = ''] = process.argv.slice(2);
const home = homeAt(join(disk, 'home'));
cpSync(template, home.root, { recursive: true, verbatimSymlinks: true });

/** 写到一个字节也写不进去。 */
function fill() {
  const file = openSync(join(disk, 'big'), 'a');
  for (let size = 1024 * 1024; size >= 1; ) {
    try {
      if (writeSync(file, Buffer.alloc(size)) < size) size = Math.floor(size / 2);
    } catch {
      size = Math.floor(size / 2);
    }
  }
  closeSync(file);
}
const makeRoom = () => rmSync(join(disk, 'big'));

async function connect() {
  const client = new pg.Client(connectionOf(home));
  client.on('error', () => {});
  await client.connect();
  return client;
}

const started = await gfs(home.root, ['start']);
const client = await connect();
await client.query('create table written (id int primary key, filler text)');
fill();
let confirmed = 0;
let failure = '';
try {
  // 每次大约 1 MB，不能压缩，很快就要新的空间。
  for (; confirmed < 200; confirmed += 1) {
    await client.query(
      `insert into written select $1, string_agg(md5(random()::text), '') from generate_series(1, 32000)`,
      [confirmed + 1],
    );
  }
} catch (error) {
  failure = String(error);
}
await client.end().catch(() => {});
// 数据库可能还在，也可能一直起不来，等它有结果。
for (let waited = 0; waited < 30 && readState(home)?.status === 'running'; waited += 1) {
  await sleep(1000);
  if (readState(home)?.parts.database && waited > 5) break;
}
const full = await gfs(home.root, ['status']);
const stopped = await gfs(home.root, ['stop']);
const left = processesOf(home.root).length;
const refused = await gfs(home.root, ['start']);
makeRoom();
const again = await gfs(home.root, ['start']);
const second = await connect();
const { rows } = await second.query(
  'select count(*)::int as count from written where length(filler) = 1024000',
);
await second.end();
// 只剩一点，放不下备份：不该停下。
const before = pidsOf(home);
writeFileSync(join(disk, 'big'), Buffer.alloc(freeBytes(disk) - 100 * 1024 * 1024));
const backup = await gfs(home.root, ['backup']);
const isUntouched = JSON.stringify(pidsOf(home)) === JSON.stringify(before);
const ended = await gfs(home.root, ['stop']);
console.log(
  JSON.stringify({
    ...{
      started,
      confirmed,
      failure,
      full,
      stopped,
      left,
      refused,
      again,
      backup,
      isUntouched,
      ended,
    },
    count: rows[0].count,
  }),
);
