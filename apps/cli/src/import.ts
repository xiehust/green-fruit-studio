import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import {
  type Database,
  findUnknownMigrations,
  migrateExactly,
  migrateToLatest,
  postgresConfigFromEnv,
  readAppliedMigrations,
} from '@green-fruit/db';
import { WORKER_LOCK } from '@green-fruit/jobs';
import { createSecretBox } from '@green-fruit/models/text';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { withKysely } from './accounts.ts';
import { countWorks, findMissingMedia } from './backup.ts';
import { copyAll, listFiles, requireSpace, sizeOfAll } from './copy.ts';
import { describeBytes, readIfExists, replaceFile } from './files.ts';
import { type Home, withData } from './home.ts';
import { tryKeys } from './keys.ts';
import { awsNames, providersOnAws } from './left-behind.ts';
import { readLocal } from './local-web.ts';
import { freshPath, stampOf, swapData } from './pending.ts';
import { createCluster, SPARE_SOCKET, withPostgres } from './postgres.ts';
import { messageOf, Problem } from './problem.ts';
import { currentVersion, isPackaged } from './programs.ts';
import { discardIncoming } from './restore.ts';
import {
  ensureSecrets,
  OPTION_NAMES,
  OPTIONS_TEMPLATE,
  readSecrets,
  saveSecrets,
  saveSettings,
} from './settings.ts';
import {
  differentTables,
  digestOf,
  fillTables,
  readLines,
  readTables,
  refuseSequences,
  SAME_FORMAT,
} from './tables.ts';

/** 旧的 studio：代码目录里的 .env 写着怎样连数据库、文件放在哪里。 */
function readOld(directory: string) {
  const content = readIfExists(join(directory, '.env'));
  if (content === null || !existsSync(join(directory, 'packages/db/src/migrations'))) {
    throw new Problem(
      `${directory} 不像是 studio 的代码目录，里面没有 .env。请写原来执行 npm start 的那个目录`,
    );
  }
  const env = parseEnv(content) as Record<string, string>;
  let postgres: pg.PoolConfig;
  try {
    postgres = postgresConfigFromEnv(env);
  } catch (error) {
    throw new Problem(`${join(directory, '.env')}：${messageOf(error)}`, { cause: error });
  }
  return {
    env,
    postgres,
    port: Number(env.PORT || 4100),
    media: resolve(directory, env.MEDIA_DIR || 'media'),
  };
}

const HOW_TO_STOP =
  '请到启动它的那个窗口按 Ctrl+C，等它退出。数据库的容器不要停，搬的时候要从那里读';

function howToConnect(error: unknown): string {
  const { code } = error as { code?: unknown };
  if (code === '28P01' || code === '28000') {
    return '用户名或密码不对，请核对旧的 .env 里的 PGUSER 和 PGPASSWORD';
  }
  if (code === '3D000') return '没有这个数据库，请核对旧的 .env 里的 PGDATABASE';
  return '它的容器要开着，没有开的话执行 docker start green-fruit-db；容器改过名字的，用 docker ps -a 找到它';
}

/** 旧的还在运行时不能搬：搬到一半它又写了新的，就漏掉了。看三处，有一处像就算。 */
async function refuseIfRunning(client: pg.Client, port: number): Promise<void> {
  const look = () =>
    client.query<{ worker: boolean; others: number }>(
      `select not pg_try_advisory_lock($1) as worker,
         (select count(*)::int from pg_stat_activity
          where datname = current_database() and backend_type = 'client backend'
            and pid <> pg_backend_pid()) as others`,
      [WORKER_LOCK],
    );
  let { rows } = await look();
  // 刚停下的，数据库要过一小会儿才知道连接断了。
  for (let tries = 0; tries < 20 && !rows[0]?.worker && rows[0]?.others; tries += 1) {
    await sleep(250);
    ({ rows } = await look());
  }
  if (rows[0]?.worker) {
    throw new Problem(`旧的 studio 还在运行：后台任务进程没有停。${HOW_TO_STOP}`);
  }
  const answer = await readLocal(port, '/api/health', 3000).catch(() => null);
  if (answer) {
    throw new Problem(`旧的 studio 还在运行：http://127.0.0.1:${port} 还打得开。${HOW_TO_STOP}`);
  }
  const others = rows[0]?.others ?? 0;
  if (others > 0) {
    throw new Problem(
      `还有 ${others} 个别的程序连着旧的数据库，可能是旧的 studio 还没有停好。${HOW_TO_STOP}。刚停下的，过半分钟再试`,
    );
  }
}

/** 真实的任务还在供应商那里，或者还排着队，搬过去之后两边都可能去取、去交。 */
async function refuseUnfinished(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from jobs
     where not simulated and status in ('queued', 'submitting', 'submitted', 'downloading')`,
  );
  const count = rows[0]?.count ?? 0;
  if (count === 0) return;
  throw new Problem(
    `旧的 studio 里还有 ${count} 个要花真钱的任务没有做完。请先启动旧的，在“生成记录”里等它们做完，或者取消还没有交上去的，再搬`,
  );
}

/** 搬了些什么，给人看。 */
export interface Imported {
  works: number;
  rows: number;
  tables: number;
  files: number;
  bytes: number;
  providers: number;
  /** 旧的里面就解不开密钥的供应商。 */
  locked: string[];
  notes: string[];
}

/** 逐表搬过去并核对。旧的那边在只读的事务里读，看到的是同一刻的内容，也写不了。 */
async function copyDatabase(from: pg.Client, to: pg.Client) {
  const tables = await readTables(from);
  const different = differentTables(tables, await readTables(to));
  if (different.length > 0) {
    throw new Problem(
      `旧的数据库和这一版程序认识的结构不一样（${different.join('、')}），可能手工改过，不能搬。旧的没有动过`,
    );
  }
  await refuseSequences(from);
  const rows = await fillTables(to, tables, {
    lines: (name) => readLines(from, name),
    digest: (name) => digestOf(from, name),
    onDifferent: (name, before, after) =>
      new Problem(
        `${name} 这张表搬过去之后和原来的不一样（原来 ${before} 行，现在 ${after} 行）。没有用它，旧的没有动过`,
      ),
  });
  return { tables: tables.length, rows };
}

/** 现在的数据里只有刚装好时建的账号，没有作品和供应商，换掉也不丢东西。 */
async function refuseUnlessEmpty(home: Home): Promise<void> {
  if (!existsSync(home.database)) return;
  const { works, providers } = await withPostgres(home, {}, (config) =>
    withKysely(config, async (db) => ({
      works: await countWorks(db),
      providers: (await db.selectFrom('providers').select('id').execute()).length,
    })),
  );
  if (works + providers === 0) return;
  if (isPackaged(home) && !currentVersion(home)) {
    // 换好数据之后、做好 gfs 命令之前被打断的。
    throw new Problem(
      `${home.root} 里已经有 ${works} 部作品和 ${providers} 个供应商。多半是上次已经搬好了，只差最后一步就被打断：不加 --from-docker，再执行一次 sh install.sh 就行`,
    );
  }
  throw new Problem(
    `${home.root} 里已经有 ${works} 部作品和 ${providers} 个供应商，不能再搬过来，会盖掉它们。请换一个安装目录，例如 export GREEN_FRUIT_HOME="$HOME/gf"`,
  );
}

/** .env 里可以带过来的几项，写进 options.env。 */
function optionsFrom(env: Record<string, string>): string {
  const lines = OPTION_NAMES.flatMap((name) => {
    const value = env[name];
    if (!value) return [];
    const mark = ['"', "'", '`'].find((one) => !value.includes(one)) ?? '"';
    return [`${name}=${mark}${value}${mark}`];
  });
  return lines.length === 0
    ? OPTIONS_TEMPLATE
    : `${OPTIONS_TEMPLATE}\n# 从旧的 .env 带过来的。\n${lines.join('\n')}\n`;
}

/**
 * 从 Docker 版的 studio 搬过来。directory 是旧的代码目录。旧的只读，一点也不改；新的先在旁边做好、全部核对过，
 * 才换成正式的数据，中途失败就收拾干净，可以重来。调用的人要先停下新的，并且拿着锁。
 *
 * 旧的数据库停在哪个版本都行：先照它执行过的迁移做一个结构一样的，把内容搬过去核对，再升级到最新。
 */
export async function importFrom(
  home: Home,
  given: string,
  { ignoreMissing = false, say = console.log }: { ignoreMissing?: boolean; say?: Say } = {},
): Promise<Imported> {
  const directory = await realpath(given).catch(() => {
    throw new Problem(`没有 ${given} 这个目录`);
  });
  const old = readOld(directory);
  if (!relative(directory, home.root).startsWith('..')) {
    throw new Problem('安装目录不能放在旧的代码目录里面');
  }
  await refuseUnlessEmpty(home);
  await discardIncoming(home);

  const source = new pg.Client({ ...old.postgres, connectionTimeoutMillis: 10_000 });
  source.on('error', () => {});
  try {
    await source.connect();
  } catch (error) {
    throw new Problem(
      `连不上旧的数据库（${old.postgres.host}:${old.postgres.port}）：${messageOf(error)}。${howToConnect(error)}`,
      { cause: error },
    );
  }
  try {
    await source.query('set default_transaction_read_only = on');
    await refuseIfRunning(source, old.port);
    await source.query('begin transaction isolation level repeatable read, read only');
    await source.query(SAME_FORMAT);
    await refuseUnfinished(source);
    const imported = await fillIncoming(home, { source, old, ignoreMissing, say });
    // 搬的时候又启动了旧的，后来写的就漏掉了。
    await source.query('commit');
    await refuseIfRunning(source, old.port);
    await swapData(home, {
      aside: freshPath(join(home.root, `data-before-import-${stampOf()}`)),
      // 里面只有刚建的账号。
      keepAside: false,
    });
    return imported;
  } catch (error) {
    await discardIncoming(home);
    throw error;
  } finally {
    await source.end().catch(() => {});
  }
}
type Say = (text: string) => void;

async function fillIncoming(
  home: Home,
  {
    source,
    old,
    ignoreMissing,
    say,
  }: { source: pg.Client; old: ReturnType<typeof readOld>; ignoreMissing: boolean; say: Say },
): Promise<Imported> {
  const incoming = withData(home, home.incoming);
  const notes: string[] = [];
  await mkdir(incoming.data, { recursive: true, mode: 0o700 });

  saveOldSecrets(incoming, old.env);
  if (Number.isInteger(old.port) && old.port >= 1024) saveSettings(incoming, { port: old.port });
  replaceFile(incoming.options, optionsFrom(old.env));
  if (old.env.APP_ORIGIN?.startsWith('https:')) {
    notes.push('旧的可以从别的机器用 https 打开，新的只能在这台机器上打开，别的机器要用 SSH 转发');
  }
  const aws = awsNames(old.env);
  if (aws.length > 0) notes.push(describeAws('旧的 .env 里', aws, home));

  say('搬数据库');
  // 旧的数据库执行过哪些迁移，就照着做，不写死是哪一版。
  const applied = await withKysely(old.postgres, async (db) => {
    const unknown = await findUnknownMigrations(db);
    if (unknown.length > 0) {
      throw new Problem(
        `旧的数据库比这一版程序新，里面有它不认识的改动（${unknown.join('、')}）。请用更新的安装包。旧的没有动过`,
      );
    }
    return readAppliedMigrations(db);
  });
  await createCluster(incoming, SPARE_SOCKET);
  const result = await withPostgres(
    home,
    { directory: incoming.database, socket: SPARE_SOCKET },
    async (config) => {
      await withKysely(config, async (db) => {
        await migrateExactly(db, applied);
      });
      const target = new pg.Client(config);
      await target.connect();
      let copied: Awaited<ReturnType<typeof copyDatabase>>;
      try {
        await target.query(SAME_FORMAT);
        copied = await copyDatabase(source, target);
      } finally {
        await target.end();
      }
      return withKysely(config, async (db) => {
        const upgraded = await migrateToLatest(db);
        if (upgraded.length > 0) say(`数据库升级了：${upgraded.join('、')}`);
        return {
          ...copied,
          works: await countWorks(db),
          missing: await findMissingMedia(db, old.media),
          ...(await checkKeys(db, incoming, {
            hasOldKey: Boolean(old.env.SECRETS_KEY),
            ignoreMissing,
          })),
          usesAws: (await providersOnAws(db)).length > 0,
        };
      });
    },
  );
  const { missing, usesAws, ...rest } = result;
  // 这个窗口里设的，这一次启动会带上，换一个窗口就没有了。没有哪家靠它连接的就不说。
  const inWindow = awsNames(process.env).filter((name) => !aws.includes(name));
  if (usesAws && inWindow.length > 0) {
    notes.push(describeAws('这个窗口里', inWindow, home));
  }
  if (missing.length > 0 && !ignoreMissing) {
    throw new Problem(
      `旧的 studio 里有 ${missing.length} 个图片或视频，记录还在，文件在 ${old.media} 里却找不到，或者大小不对，例如 ${missing[0]}。请先看看是不是写错了目录。整套都在 Docker 里运行的（docker compose up），图片和视频在 Docker 的数据卷里，这条命令搬不了。确定找不回来、照样要搬的话，加上 --ignore-missing 再执行一次`,
    );
  }
  if (missing.length > 0) notes.push(`有 ${missing.length} 个图片或视频在旧的里面就找不到，没有搬`);

  say('搬图片和视频');
  await mkdir(incoming.media, { recursive: true, mode: 0o700 });
  let files = 0;
  let bytes = 0;
  if (existsSync(old.media)) {
    const skip = (path: string) => path.startsWith('.');
    const found = await listFiles(old.media, skip);
    requireSpace(home.root, await sizeOfAll(old.media, found.files), '搬过来');
    const list = Object.values(await copyAll(old.media, incoming.media, { skip }));
    files = list.length;
    bytes = list.reduce((sum, file) => sum + file.bytes, 0);
  }
  return { ...rest, files, bytes, notes };
}

/** 主密钥要用原来的，不然保存过的供应商密钥解不开。 */
function saveOldSecrets(incoming: Home, env: Record<string, string>): void {
  ensureSecrets(incoming);
  const made = readSecrets(incoming);
  if (env.SECRETS_KEY && !createSecretBoxOrNull(env.SECRETS_KEY)) {
    throw new Problem('旧的 .env 里的 SECRETS_KEY 不对，要是 64 个十六进制字符');
  }
  saveSecrets(incoming, {
    // 沿用原来的，登录着的网页不用重新登录。
    sessionSecret:
      (env.SESSION_SECRET?.length ?? 0) >= 32 ? env.SESSION_SECRET : made.sessionSecret,
    secretsKey: env.SECRETS_KEY || made.secretsKey,
  } as typeof made);
}

function createSecretBoxOrNull(value: string) {
  try {
    return createSecretBox(value);
  } catch {
    return null;
  }
}

async function checkKeys(
  db: Kysely<Database>,
  incoming: Home,
  { hasOldKey, ignoreMissing }: { hasOldKey: boolean; ignoreMissing: boolean },
) {
  const { total, opened, locked } = await tryKeys(db, incoming);
  if (locked.length > 0 && !hasOldKey) {
    throw new Problem(
      '旧的 .env 里没有 SECRETS_KEY，可是数据库里有加密保存的供应商密钥，没有它就解不开。请把原来用的 SECRETS_KEY 写进旧的 .env，再搬',
    );
  }
  // 一家都解不开，多半是 SECRETS_KEY 写错了。搬过去之后就不能在原地再搬一次，所以先停下。
  if (locked.length > 0 && locked.length === opened.length && !ignoreMissing) {
    throw new Problem(
      `用旧的 .env 里的 SECRETS_KEY，${locked.length} 个供应商的密钥一个都解不开，多半是写错了。请找回原来用的那一个，写进旧的 .env 再搬。确定找不回来、照样要搬的话，加上 --ignore-missing 再执行一次，密钥以后重新填`,
    );
  }
  return { providers: total, locked: locked.map(({ name }) => name) };
}

/** 只写名字，不写内容，里面可能有密钥。 */
const describeAws = (where: string, names: string[], { options }: Home) =>
  `${where}有 AWS 的设置：${names.join('、')}。没有搬过来。用这台机器的 AWS 身份连接模型的，要把它们写进 ${options}，一行一个，写法和 .env 一样，再执行 gfs stop 和 gfs start`;

export function describeImported(imported: Imported): string[] {
  const { works, rows, tables, files, bytes, providers, locked, notes } = imported;
  return [
    `搬过来了：${works} 部作品，${providers} 个供应商，${files} 个图片、配音和视频（${describeBytes(bytes)}）。数据库 ${tables} 张表、${rows} 行，每张表的条数和内容、每个文件的校验值都核对过，和原来的一样`,
    ...(locked.length > 0
      ? [`${locked.join('、')} 的密钥用旧的 SECRETS_KEY 解不开，原来就用不了，要重新填`]
      : []),
    ...notes,
    '照旧要登录，用原来的用户名和密码；只有你自己用这台电脑的，可以改成不用登录：gfs login off。旧的没有动过。以后只用新的，旧的不要再启动，否则两边会各改各的',
  ];
}
