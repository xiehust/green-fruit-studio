import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from '@green-fruit/shared';
import pg from 'pg';
import { vi } from 'vitest';
import { dumpFiles, dumpTables } from '../../../test/support/dump.ts';
import { browserOf, gfs, gfsOk, pidsOf, processesOf, query } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { KEY, readyToSubmit } from '../../../test/support/magi-home.ts';
import { makeStudio0010, readDump } from '../../../test/support/old-studio.ts';
import { freePort } from '../../../test/support/ports.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import { settingsClient } from '../../api/test/support.ts';
import { type BackupRecord, createBackup, listBackups, removeOldBackups } from '../src/backup.ts';
import type { Home } from '../src/home.ts';
import { swapData, writePending } from '../src/pending.ts';
import { withPostgres } from '../src/postgres.ts';
import {
  compareJobs,
  describeLater,
  describeSettled,
  hasLater,
  prepareIncoming,
} from '../src/restore.ts';
import { whileLocked } from '../src/start.ts';

// GitHub 的机器忙的时候，几条同时跑要慢一倍。
vi.setConfig({ testTimeout: 180_000 });

const tablesOf = async (home: Home) => (await dumpTables((sql) => query(home, sql))).tables;
const filesOf = (home: Home) => dumpFiles(home.media, (path) => path.startsWith('.'));
/** 登录过的浏览器，像人一样建作品、传图。 */
async function signedIn(home: Home) {
  const browser = browserOf(home);
  await browser.signIn();
  return settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
}
/** 留下一部归档了的，和一部删掉了、只剩名字的。 */
async function leaveArchivedAndDeleted(me: ReturnType<typeof settingsClient>) {
  const [archived, deleted] = [await me.newWork(), await me.newWork()];
  await me.post('/api/works/archive', { workIds: [archived.id, deleted.id] });
  const response = await me.send('POST', `/api/works/${deleted.id}/deletion`, {
    body: { name: deleted.name },
  });
  if (response.statusCode !== 204) throw new Error(response.body);
}
const backupIn = (output: string) => /^ {2}(\/.+)$/m.exec(output)?.[1] ?? '';

test.concurrent('备份再恢复：每一行、每个文件都和备份时一样，之后做的挪到一边，不删', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome('有 空格');
  await gfsOk(home.root, ['start']);
  const me = await signedIn(home);
  await me.newReadyShot({ texts: ['走吧。'] });
  await leaveArchivedAndDeleted(me);
  const before = { tables: await tablesOf(home), files: await filesOf(home) };
  const secrets = readFileSync(home.secrets, 'utf8');
  expect(Object.keys(before.files).length).toBeGreaterThan(3);

  const output = await gfsOk(home.root, ['backup']);
  expect(output).toMatch(/每个文件都核对过.*里面有你保存的密钥，不要发给别人/s);
  const backup = backupIn(output);
  expect(backup).toContain(home.backups);
  // 停了一会儿，做完又在运行了。
  expect(pidsOf(home).worker).not.toBe(0);
  for (const path of [backup, join(backup, 'secrets.json'), join(backup, 'db/PG_VERSION')]) {
    expect(statSync(path).mode & 0o077, path).toBe(0);
  }
  expect(await gfsOk(home.root, ['restore'])).toContain(`2 部作品  自己做的  ${backup}`);

  await me.newReadyShot();
  await gfsOk(home.root, ['password'], { input: 'a later long password\n' });
  const later = await filesOf(home);
  const asked = await gfs(home.root, ['restore', backup]);
  expect([asked.code, asked.output]).toEqual([1, expect.stringContaining('加上 --yes')]);
  // 没有恢复，准备好的那一份也不留，里面有密钥。
  expect(existsSync(home.incoming)).toBe(false);
  const laterTables = await tablesOf(home);
  const restored = await gfsOk(home.root, ['restore', backup, '--yes']);
  expect(restored).toMatch(
    /在那之后做的内容、花的钱.*备份之后没有提交过要花真钱的任务.*现在的数据不删/s,
  );
  expect({ tables: await tablesOf(home), files: await filesOf(home) }).toEqual(before);
  expect(readFileSync(home.secrets, 'utf8')).toBe(secrets);
  // 密码也回到备份时的。
  expect((await browserOf(home).signIn()).statusCode).toBe(200);

  const [aside = ''] = readdirSync(home.root).filter((name) => name.startsWith('data-before'));
  expect(restored).toContain(join(home.root, aside));
  expect(await dumpFiles(join(home.root, aside, 'media'), (path) => path.startsWith('.'))).toEqual(
    later,
  );
  expect(existsSync(home.incoming) || existsSync(home.pending)).toBe(false);

  // 恢复错了，换回挪开的那一份；换过来的也还在，可以再换。
  expect(await gfsOk(home.root, ['restore'])).toContain(join(home.root, aside));
  const back = await gfsOk(home.root, ['restore', aside, '--yes']);
  expect(back).toContain('换回来了');
  expect({ tables: await tablesOf(home), files: await filesOf(home) }).toEqual({
    tables: laterTables,
    files: later,
  });
  expect((await browserOf(home).signIn('owner', 'a later long password')).statusCode).toBe(200);
  const [second = '', ...others] = readdirSync(home.root).filter((one) =>
    one.startsWith('data-before'),
  );
  expect([others, back]).toEqual([[], expect.stringContaining(join(home.root, second))]);
  await gfsOk(home.root, ['restore', join(home.root, second), '--yes']);
  // 中间登录过，所以不比登录记录。
  expect({ ...(await tablesOf(home)), sessions: [] }).toEqual({ ...before.tables, sessions: [] });
});

test('备份之后交过供应商的算哪些：没有交上去的、太忙停下之后又试过的都算', ({ expect }) => {
  const job = (id: string, status: string, busy_refusals = 0, cost_state = 'reserved') => ({
    ...{ id, status, busy_refusals, cost_state },
    ...{ cost_cents: 250, is_free: false },
  });
  const own = (id: string, status: string) => ({
    ...job(id, status),
    ...{ cost_cents: 0, is_free: true },
  });
  const then = [
    job('排队', 'queued'),
    job('还在排队', 'queued'),
    job('已经交了', 'submitted'),
    job('太忙', 'unknown', 3),
    job('太忙又被拒绝', 'unknown', 3),
    job('太忙没有动', 'unknown', 3),
    job('太忙刚点了再试', 'unknown', 3),
    job('状态不明', 'unknown'),
    own('自己的机器', 'queued'),
    own('自己的机器，还在排队', 'queued'),
  ];
  const now = [
    job('排队', 'succeeded', 0, 'settled'),
    job('还在排队', 'queued'),
    job('已经交了', 'succeeded', 0, 'settled'),
    job('太忙', 'succeeded', 3, 'settled'),
    job('太忙又被拒绝', 'unknown', 6),
    job('太忙没有动', 'unknown', 3),
    job('太忙刚点了再试', 'queued', 3),
    job('状态不明', 'cancelled', 0, 'released'),
    job('新的', 'submitted'),
    job('新的，没有扣费', 'failed', 0, 'released'),
    own('自己的机器', 'submitted'),
    own('自己的机器，还在排队', 'queued'),
  ];
  expect(compareJobs(now, then)).toEqual({ count: 4, cents: 1000, free: 1 });
});

test('恢复之前的说明：自己部署的和要花钱的分开写，不叫人去控制台核对', ({ expect }) => {
  const none = { unknown: 0, onOwnMachine: 0, failed: 0, music: 0, retried: 0 };
  const own = describeSettled({ ...none, onOwnMachine: 2 }).join();
  expect(own).toContain('备份里有 2 个任务还没有交给自己部署的机器');
  expect(own).not.toMatch(/控制台|供应商|预算/);
  const both = describeSettled({ ...none, unknown: 1, onOwnMachine: 2 });
  expect(both[0]).toContain('有 1 个真实任务还没有交给供应商');
  expect(both.at(-1)).toContain('有 2 个任务还没有交给自己部署的机器');

  // 歌和配乐不收钱，也不是拆剧本，单独说。
  const songs = describeSettled({ ...none, music: 3 }).join();
  expect(songs).toMatch(/有 3 首歌、配乐.*没有成功.*不收钱/);
  expect(songs).not.toMatch(/拆剧本|花费|预算|控制台/);

  expect(describeLater({ count: 0, cents: 0, free: 0 })).toBe('备份之后没有提交过要花真钱的任务');
  expect(describeLater({ count: 0, cents: 0, free: 3 })).toMatch(
    /^备份之后没有提交过要花真钱的任务。另外给自己部署的机器交过 3 个，不收钱/,
  );
  expect(describeLater({ count: 2, cents: 500, free: 1 })).toMatch(
    /提交过 2 个真实任务，共 5\.00 元.*另外给自己部署的机器交过 1 个/,
  );
  expect([hasLater(null), hasLater({ count: 0, cents: 0, free: 1 })]).toEqual([true, true]);
  expect(hasLater({ count: 0, cents: 0, free: 0 })).toBe(false);
});

test.concurrent('恢复之后，备份里排队的真实任务不再交；有编号的接着取；说清楚之后花了多少', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const fake = await startSandAi({ key: KEY });
  try {
    const { me, shot, newShot } = await readyToSubmit(home, fake);
    const waitFor = async (job: Job, status: string) => {
      await expect
        .poll(async () => (await me.readJob(job.id)).status, { timeout: 40_000 })
        .toBe(status);
      return me.readJob(job.id);
    };
    // 一个已经交上去，正在做；一个余额不足，还排着队。
    fake.state.progress = ['queued'];
    const submitted = await me.submitVideo(shot);
    await waitFor(submitted, 'submitted');
    fake.next('create', ({ reply }) =>
      reply(400, { code: 'insufficient_credits', message: '', details: {} }),
    );
    const queued = await me.submitVideo(await newShot());
    await expect
      .poll(async () => (await me.readJob(queued.id)).problem, { timeout: 40_000 })
      .toContain('余额');
    // 还有一个要交给自己部署的机器，它没有开。
    await me.post('/api/providers', {
      ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
      ...{ auth: 'none', baseUrl: `http://127.0.0.1:${await freePort()}` },
    });
    const ownShot = await newShot();
    await me.post(`/api/segments/${ownShot.segment.id}/video-model`, {
      ...{ videoModel: 'self-hosted-magi-2', replaces: 'magi-2' },
    });
    const own = await me.submitVideo(ownShot);
    const backup = backupIn(await gfsOk(home.root, ['backup']));

    // 备份之后充了值，排队的交上去了，又另外提交了一个，都做好了。
    await query(home, `update jobs set next_attempt_at = now() where id = '${queued.id}'`);
    fake.state.progress = ['succeeded'];
    await waitFor(queued, 'succeeded');
    const extra = await me.submitVideo(await newShot());
    await waitFor(extra, 'succeeded');
    await waitFor(submitted, 'succeeded');
    const [spent] = await query<{ cents: number }>(
      home,
      `select sum(cost_cents)::int as cents from jobs where id in ('${queued.id}', '${extra.id}')`,
    );
    // 又有一个余额不足停着，等下换回来时用。
    fake.next('create', ({ reply }) =>
      reply(400, { code: 'insufficient_credits', message: '', details: {} }),
    );
    const held = await me.submitVideo(await newShot());
    await expect
      .poll(async () => (await me.readJob(held.id)).problem, { timeout: 40_000 })
      .toContain('余额');
    const created = fake.count('create');

    const output = await gfsOk(home.root, ['restore', backup, '--yes']);
    const yuan = ((spent?.cents ?? 0) / 100).toFixed(2);
    expect(output).toContain(`备份之后提交过 2 个真实任务，共 ${yuan} 元`);
    expect(output).toContain('有 1 个真实任务还没有交给供应商');
    expect(output).toContain('有 1 个任务还没有交给自己部署的机器');
    const ownNow = await me.readJob(own.id);
    expect(ownNow.status).toBe('unknown');
    expect(ownNow.problem).not.toMatch(/扣过费|控制台/);
    const unknown = await me.readJob(queued.id);
    expect(unknown).toMatchObject({ status: 'unknown', costState: 'reserved' });
    expect(unknown.problem).toMatch(/恢复了 \d{4}-\d\d-\d\d \d\d:\d\d 的备份.*请到控制台核对/);
    // 有编号的照常取回来。
    await waitFor(submitted, 'succeeded');
    await query(home, 'select pg_sleep(3)');
    expect(fake.count('create')).toBe(created);
    expect((await me.readJob(queued.id)).status).toBe('unknown');
    // 由人决定：确认没有交过，就释放。
    await me.post(`/api/jobs/${queued.id}/resolve`, { action: 'not_submitted' });
    expect((await me.readJob(queued.id)).status).toBe('cancelled');

    // 换回挪开的那一份：这一份里后来又交过真实任务，所以那边停着的也不自动再交。
    await waitFor(await me.submitVideo(await newShot()), 'succeeded');
    const [aside = ''] = readdirSync(home.root).filter((name) => name.startsWith('data-before'));
    const back = await gfsOk(home.root, ['restore', aside, '--yes']);
    expect(back).toContain('备份之后提交过 1 个真实任务');
    expect(back).toContain('有 1 个真实任务还没有交给供应商');
    expect((await me.readJob(held.id)).status).toBe('unknown');
    expect((await me.readJob(extra.id)).status).toBe('succeeded');
  } finally {
    await fake.stop();
  }
});

test.concurrent('旧版本的备份恢复之后自动升级；比程序新的、别的系统的、坏了的都拒绝，现在的不动', async ({
  installedHome,
  emptyHome,
  expect,
}) => {
  // 用停在 0010 的内容做一份备份。
  const old = await installedHome();
  await gfsOk(old.root, ['stop']);
  const source = await makeStudio0010();
  await source.pool.end();
  const dump = await readDump();
  const backup = await whileLocked(old, async () => {
    await withPostgres(old, { database: 'postgres' }, async (config) => {
      const client = new pg.Client(config);
      await client.connect();
      await client.query('drop database green_fruit');
      await client.query('create database green_fruit');
      await client.end();
    });
    await withPostgres(old, {}, async (config) => {
      const client = new pg.Client(config);
      await client.connect();
      await client.query(dump);
      await client.end();
    });
    await rm(old.media, { recursive: true });
    await rename(source.media, old.media);
    return createBackup(old);
  });
  expect(backup.record.migrations.at(-1)).toBe('0010_home');
  expect(backup.missing).toBe(0);
  await rm(source.directory, { recursive: true });

  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const before = await tablesOf(home);
  const recordPath = join(backup.path, 'backup.json');
  const record = readFileSync(recordPath, 'utf8');
  const refuse = async (expected: string) => {
    const pids = pidsOf(home);
    const { code, output } = await gfs(home.root, ['restore', backup.path, '--yes']);
    expect([code, output]).toEqual([1, expect.stringContaining(expected)]);
    // 一直在运行，没有停过。
    expect(pidsOf(home)).toEqual(pids);
    expect(existsSync(home.incoming)).toBe(false);
  };
  const withRecord = async (change: object, expected: string) => {
    await writeFile(recordPath, JSON.stringify({ ...(JSON.parse(record) as object), ...change }));
    await refuse(expected);
    await writeFile(recordPath, record);
  };
  await withRecord({ platform: 'darwin-arm64' }, '是在 darwin-arm64 上做的');
  await withRecord({ format: 9 }, '请先更新 studio，再恢复');
  await writeFile(recordPath, '{');
  await refuse('坏了，读不出来');
  await writeFile(recordPath, record);
  const { files } = JSON.parse(record) as BackupRecord;
  const [picture = ''] = Object.keys(files).filter((path) => path.startsWith('media/'));
  await rename(join(backup.path, picture), join(backup.path, 'moved'));
  await refuse('不见了');
  await rename(join(backup.path, 'moved'), join(backup.path, picture));
  await appendFile(join(backup.path, 'media/extra'), '');
  await refuse('是多出来的');
  await rm(join(backup.path, 'media/extra'));
  await appendFile(join(backup.path, picture), 'x');
  await refuse('和备份时不一样，可能坏了');
  expect(await tablesOf(home)).toEqual(before);
  await writeFile(
    join(backup.path, picture),
    readFileSync(join(backup.path, picture)).subarray(0, -1),
  );

  await gfsOk(home.root, ['restore', backup.path, '--yes']);
  const [{ latest } = { latest: '' }] = await query<{ latest: string }>(
    home,
    'select max(name) as latest from kysely_migration',
  );
  expect(latest > '0010_home').toBe(true);
  expect((await tablesOf(home)).works).toHaveLength(3);
  expect((await browserOf(home).signIn()).statusCode).toBe(200);

  // 比程序新的：数据库里有不认识的迁移。
  await query(home, `insert into kysely_migration values ('9999_future', now()::text)`);
  await gfsOk(home.root, ['stop']);
  const newer = await whileLocked(home, () => createBackup(home));
  const other = await emptyHome();
  await gfsOk(other.root, ['setup', '--username', 'owner'], { input: 'correct horse battery\n' });
  const { code, output } = await gfs(other.root, ['restore', newer.path, '--yes']);
  expect([code, output]).toEqual([1, expect.stringContaining('比现在的程序新')]);
});

test.concurrent('备份做不成时照样启动，不留下半份；放在 data 里面的不行', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  const blocked = join(home.root, 'file');
  await writeFile(blocked, '');
  const { code, output } = await gfs(home.root, ['backup', join(blocked, 'x')]);
  expect([code, output]).toEqual([1, expect.stringContaining('建不了目录')]);
  expect(pidsOf(home).worker).not.toBe(0);
  expect((await gfs(home.root, ['backup', join(home.data, 'x')])).output).toContain(
    '不能放在 data 里面',
  );
  const elsewhere = await mkdtemp(join(tmpdir(), 'gf-else-'));
  const { size } = statSync(home.secrets);
  const backup = backupIn(await gfsOk(home.root, ['backup', elsewhere]));
  expect(readdirSync(elsewhere)).toHaveLength(1);
  expect(statSync(join(backup, 'secrets.json')).size).toBe(size);
  await rm(elsewhere, { recursive: true });
  expect(existsSync(home.backups)).toBe(false);
});

test.concurrent('恢复的启动不了，自动换回原来的，写明原因', async ({ installedHome, expect }) => {
  const home = await installedHome();
  await writeFile(home.options, 'SIMULATED_STEP_MS=abc\n');
  const backup = backupIn(await gfsOk(home.root, ['backup']));
  await writeFile(home.options, '');
  await gfsOk(home.root, ['start']);
  const me = await signedIn(home);
  await me.newWork();
  const { code, output } = await gfs(home.root, ['restore', backup, '--yes']);
  expect([code, output]).toEqual([
    1,
    expect.stringMatching(/已经换回原来的，正在运行。原因：.*SIMULATED_STEP_MS/s),
  ]);
  expect((await tablesOf(home)).works).toHaveLength(1);
  expect(readdirSync(home.root).filter((name) => name.startsWith('data'))).toEqual(['data']);
});

test.concurrent('换数据的两步之间断电：下一条命令接着换完，两份都不丢', async ({
  installedHome,
  expect,
}) => {
  for (const isMovedAside of [false, true]) {
    const home = await installedHome();
    const { path } = await whileLocked(home, () => createBackup(home));
    await gfsOk(home.root, ['start']);
    await (await signedIn(home)).newWork();
    await gfsOk(home.root, ['stop']);
    const aside = join(home.root, 'data-before-restore-1');
    await prepareIncoming(home, path, { settle: true });
    writePending(home, { kind: 'swap', aside, keepAside: true });
    if (isMovedAside) await rename(home.data, aside);
    expect((await gfs(home.root, ['status'])).output).toContain('会接着做完');

    expect(await gfsOk(home.root, ['start'])).toContain('接着做完');
    expect((await tablesOf(home)).works).toEqual([]);
    expect(existsSync(join(aside, 'db/PG_VERSION'))).toBe(true);
    expect(existsSync(home.pending)).toBe(false);
    // 挪开的那一份还是完整的。
    await gfsOk(home.root, ['stop']);
    await whileLocked(home, () =>
      swapData(home, { aside: join(home.root, 'data-second'), keepAside: true, from: aside }),
    );
    await gfsOk(home.root, ['start']);
    expect((await tablesOf(home)).works).toHaveLength(1);
  }
});

test.concurrent('自动做的备份只留 3 份，和数据共用图片；自己做的一份也不删', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  await writeFile(join(home.media, crypto.randomUUID()), 'picture');
  const made = await whileLocked(home, async () => {
    const paths = [(await createBackup(home)).path];
    for (let count = 0; count < 5; count += 1) {
      paths.push((await createBackup(home, { automatic: true })).path);
    }
    return paths;
  });
  await mkdir(join(home.backups, 'my-notes'));
  await removeOldBackups(home);
  expect(
    listBackups(home)
      .map(({ path }) => path)
      .toSorted(),
  ).toEqual([made[0], ...made.slice(3)].toSorted());
  expect(existsSync(join(home.backups, 'my-notes'))).toBe(true);
  const [picture = ''] = readdirSync(home.media).filter((name) => !name.startsWith('.'));
  const inode = (root: string) => statSync(join(root, 'media', picture)).ino;
  expect(inode(made[5] ?? '')).toBe(inode(home.data));
  // 自己做的要能单独留着，是真的复制了一份。
  expect(inode(made[0] ?? '')).not.toBe(inode(home.data));
  expect(processesOf(home.root)).toEqual([]);
});
