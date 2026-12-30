import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { appendFile, chmod, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createSecretBox, openKey } from '@green-fruit/models/text';
import type { Music, Work } from '@green-fruit/shared';
import pg from 'pg';
import { expect, vi } from 'vitest';
import { dumpFiles, dumpTables } from '../../../test/support/dump.ts';
import { browserOf, gfs, gfsOk, processesOf, query, startGfs } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import {
  makeOldDirectory,
  makeStudio0010,
  type OldStudio,
  SECRETS_KEY,
} from '../../../test/support/old-studio.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from '../../api/test/support.ts';
import type { Home } from '../src/home.ts';
import { serviceEnv } from '../src/settings.ts';

vi.setConfig({ testTimeout: 180_000 });

const readOld = (old: OldStudio, columns?: Record<string, string[]>) =>
  dumpTables(old.query, columns);
const readNew = (home: Home, columns?: Record<string, string[]>) =>
  dumpTables((sql) => query(home, sql), columns);

/** 旧的那边现在的样子：每一行，每个文件，包括 .env。 */
const look = async (old: OldStudio) => ({
  tables: (await readOld(old)).tables,
  files: await dumpFiles(old.directory),
});

async function removeOld(old: OldStudio) {
  await old.pool.end();
  await rm(old.directory, { recursive: true, force: true });
}

test('从 0010 的旧数据搬过来：一条命令装好、搬好、启动；每一行、每个文件都在，密钥解得开，旧的一点没动', async ({
  emptyHome,
}) => {
  const home = await emptyHome('新的 家');
  const old = await makeStudio0010({ MODEL_ALLOWED_HOSTS: '127.0.0.1:11434' });
  const before = await look(old);
  const output = await gfsOk(home.root, ['setup', '--from-docker', old.directory]);
  expect(output).toContain('数据库升级了：0011_segments_and_held_jobs');
  expect(output).toContain('搬过来了：3 部作品，1 个供应商，40 个图片、配音和视频');
  expect(output).toContain(`http://127.0.0.1:${old.port}`);
  expect(output).not.toMatch(/解不开|old-session-secret|abababab/);

  // 升级会加列，所以只比旧的有的那些列。
  const { tables, columns } = await readOld(old);
  const now = (await readNew(home, columns)).tables;
  expect(Object.keys(now)).toEqual(Object.keys(tables));
  // 启动之后又登录过、处理过的不算。真的生成过的视频，后台会把声音取出来，多一个文件。
  for (const [name, rows] of Object.entries(tables)) {
    if (['purpose_models', 'media_files'].includes(name))
      expect(now[name], name).toEqual(expect.arrayContaining(rows));
    else expect(now[name], name).toEqual(rows);
  }
  expect(tables.works).toHaveLength(3);
  expect(tables.jobs?.length).toBeGreaterThan(15);
  expect(tables.selections?.length).toBeGreaterThan(0);

  const skip = (path: string) => path.startsWith('.');
  // 每个文件都在，内容一样。多出来的只有上面说的声音。
  expect(await dumpFiles(home.media, skip)).toMatchObject(await dumpFiles(old.media, skip));
  const [provider] = await query(home, 'select * from providers');
  expect(openKey(provider as never, createSecretBox(SECRETS_KEY))).toEqual({
    key: 'sk-sand-very-secret-7f3a',
  });
  expect(readFileSync(home.options, 'utf8')).toContain('MODEL_ALLOWED_HOSTS="127.0.0.1:11434"');

  // 用原来的账号登录，作品、花费和视频都看得到。
  const browser = browserOf(home);
  expect((await browser.signIn()).statusCode).toBe(200);
  const works = (await browser.send('GET', '/api/works')).json<Work[] | { works: Work[] }>();
  expect(JSON.stringify(works)).toContain('示例：雨夜站台');
  const [video] = await query<{ id: string; bytes: string }>(
    home,
    `select id, byte_size::text as bytes from media_files where byte_size = 51031`,
  );
  const played = await browser.send('GET', `/api/media/${video?.id}`);
  expect([played.statusCode, played.headers['content-type']]).toEqual([200, 'video/mp4']);

  expect(await look(old)).toEqual(before);
  // 有内容之后不能再搬一次。
  const again = await gfs(home.root, ['import', old.directory]);
  expect([again.code, again.output]).toEqual([1, expect.stringContaining('已经有 3 部作品')]);
  await removeOld(old);
});

test('从最新的版本搬过来：不用升级，逐表完全一致；装好之后也能搬', async ({ installedHome }) => {
  const home = await installedHome();
  const studio = await startStudio();
  const me = settingsClient(await studio.signedIn('xiaoming', 'admin'));
  const { shot } = await me.newReadyShot({ texts: ['走吧。', '好。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  await me.submitVideo(shot);
  await completeJobs(studio);
  // 正在用的音乐是从设置里自动算出来的一列，不能照着写进去。
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  const uploaded = await me.send('POST', `/api/works/${shot.work.id}/musics?${query}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const music = {
    musicId: uploaded.json<Music>().id,
    ...{ fromMs: 0, volume: 40, ducks: true, fadesOut: true },
  };
  const saved = await me.send('PATCH', `/api/episodes/${shot.episode.id}/final-cut`, {
    body: { version: 1, saveId: crypto.randomUUID(), music },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const { connection, pool, setDatabaseAvailable, mediaDirectory } = studio;
  const old = await makeOldDirectory(
    { connection, pool, setAvailable: setDatabaseAvailable },
    { MEDIA_DIR: mediaDirectory },
  );
  await studio.app.close();
  // 停好的 studio 不会还连着数据库。
  await pool.end();
  const { tables } = await readOld(old);
  expect(tables.jobs).toHaveLength(3);
  expect(tables.final_cuts).toHaveLength(1);
  expect(await gfsOk(home.root, ['import', old.directory])).toContain('搬过来了：1 部作品');
  // 没有在运行的，搬完也不启动。
  expect(processesOf(home.root)).toEqual([]);
  expect(readdirSync(home.root)).not.toContain('incoming');
  expect(readdirSync(home.root).filter((name) => name.startsWith('data'))).toEqual(['data']);
  await gfsOk(home.root, ['start']);
  expect((await readNew(home)).tables).toEqual(tables);
  expect((await browserOf(home).signIn('xiaoming')).statusCode).toBe(200);
  await rm(old.directory, { recursive: true });
  await rm(mediaDirectory, { recursive: true });
});

test('旧的还在运行、还有真实任务没做完、版本更新、改过结构时都拒绝，两边都不动', async ({
  emptyHome,
}) => {
  const home = await emptyHome();
  const old = await makeStudio0010();
  const refuse = async (expected: string | RegExp) => {
    const before = await look(old);
    const { code, output } = await gfs(home.root, ['setup', '--from-docker', old.directory]);
    expect([code, output]).toEqual([1, expect.stringMatching(expected)]);
    expect(existsSync(home.data)).toBe(false);
    expect(existsSync(home.incoming)).toBe(false);
    expect(await look(old)).toEqual(before);
  };
  const other = new pg.Client(old.connection);
  await other.connect();
  // 后台任务进程工作时拿着的锁。
  await other.query('select pg_advisory_lock(4100001)');
  await refuse(/还在运行：后台任务进程没有停.*按 Ctrl\+C/);
  await other.query('select pg_advisory_unlock_all()');
  await refuse('个别的程序连着旧的数据库');
  await other.end();

  const page = createServer((_request, response) => response.end('{}')).listen(
    old.port,
    '127.0.0.1',
  );
  await once(page, 'listening');
  await refuse(`127.0.0.1:${old.port} 还打得开`);
  page.closeAllConnections();
  page.close();

  const change = async (sql: string, undo: string, expected: string) => {
    await old.query(sql);
    await refuse(expected);
    await old.query(undo);
  };
  await change(
    `update jobs set status = 'submitted', cost_state = 'reserved', provider_job_id = 'x' where status = 'unknown' and not simulated`,
    `update jobs set status = 'unknown', provider_job_id = null where provider_job_id = 'x'`,
    '还有 1 个要花真钱的任务没有做完',
  );
  await change(
    `insert into kysely_migration values ('9999_future', now()::text)`,
    `delete from kysely_migration where name = '9999_future'`,
    '比这一版程序新.*9999_future',
  );
  await change(
    'alter table works add extra text',
    'alter table works drop extra',
    '结构不一样（works）',
  );
  await removeOld(old);
});

test('写错目录、连不上、少了文件或主密钥时，说明怎么办', async ({ emptyHome }) => {
  const home = await emptyHome();
  const old = await makeStudio0010();
  const setup = (...more: string[]) =>
    gfs(home.root, ['setup', '--from-docker', old.directory, ...more]);
  expect((await gfs(home.root, ['setup', '--from-docker', '/nowhere'])).output).toContain(
    '没有 /nowhere 这个目录',
  );
  expect((await gfs(home.root, ['setup', '--from-docker', home.root])).output).toContain(
    '不像是 studio 的代码目录',
  );
  const env = readFileSync(join(old.directory, '.env'), 'utf8');
  const withEnv = async (name: string, value: string) => {
    const changed = env.replace(new RegExp(`^${name}=.*$`, 'm'), `${name}=${value}`);
    await writeFile(join(old.directory, '.env'), changed);
    const { code, output } = await setup();
    await writeFile(join(old.directory, '.env'), env);
    expect(code).toBe(1);
    return output;
  };
  expect(await withEnv('PGHOST', '/nonexistent')).toContain('docker start green-fruit-db');
  expect(await withEnv('SECRETS_KEY', '')).toContain('没有 SECRETS_KEY');
  const wrong = await withEnv('SECRETS_KEY', 'too-short-secret');
  expect(wrong).toContain('SECRETS_KEY 不对');
  expect(wrong).not.toContain('too-short-secret');
  expect(await withEnv('SECRETS_KEY', 'cd'.repeat(32))).toMatch(/一个都解不开.*--ignore-missing/);
  expect(await withEnv('PGDATABASE', 'nowhere')).toContain('PGDATABASE');

  const [gone = ''] = readdirSync(old.media).filter((name) => !name.startsWith('.'));
  await rename(join(old.media, gone), join(old.directory, 'moved'));
  const missing = await setup();
  expect([missing.code, missing.output]).toEqual([
    1,
    expect.stringMatching(new RegExp(`有 1 个图片或视频.*找不到.*${gone}.*--ignore-missing`)),
  ]);
  expect(existsSync(home.data)).toBe(false);

  // 照样搬。AWS 的设置只提醒名字，不写内容；写进 options.env 之后就会带给服务。
  const aws = 'AWS_PROFILE=my-secret-profile\nAWS_REGION=us-east-1\n';
  await writeFile(join(old.directory, '.env'), `${env}${aws}`);
  const done = await setup('--ignore-missing');
  expect(done.code, done.output).toBe(0);
  expect(done.output).toMatch(/旧的 \.env 里有 AWS 的设置：AWS_PROFILE、AWS_REGION。没有搬过来/);
  expect(done.output).toContain(home.options);
  expect(done.output).not.toContain('my-secret-profile');
  await appendFile(home.options, `${aws}PGHOST=elsewhere\n`);
  expect(serviceEnv(home, 1).api).toMatchObject({
    AWS_PROFILE: 'my-secret-profile',
    PGHOST: home.run,
  });
  await removeOld(old);
});

test('搬到一半失败或被强行结束：旧的没动，新的收拾干净，再搬一次就好', async ({
  installedHome,
}) => {
  const home = await installedHome();
  const old = await makeStudio0010();
  const before = await look(old);
  const [locked = ''] = readdirSync(old.media).filter((name) => !name.startsWith('.'));
  await chmod(join(old.media, locked), 0o000);
  const failed = await gfs(home.root, ['import', old.directory]);
  expect(failed.code).toBe(1);
  await chmod(join(old.media, locked), 0o600);
  expect(existsSync(home.incoming)).toBe(false);
  // 原来装好的还能用。
  await gfsOk(home.root, ['start']);
  expect((await browserOf(home).signIn()).statusCode).toBe(200);

  const importing = startGfs(home.root, ['import', old.directory]);
  await expect.poll(() => existsSync(join(home.incoming, 'db')), { timeout: 30_000 }).toBe(true);
  importing.child.kill('SIGKILL');
  await importing.finished;
  expect(await look(old)).toEqual(before);

  await gfsOk(home.root, ['import', old.directory]);
  await gfsOk(home.root, ['start']);
  expect((await readNew(home)).tables.works).toHaveLength(3);
  expect(await look(old)).toEqual(before);
  await removeOld(old);
});
