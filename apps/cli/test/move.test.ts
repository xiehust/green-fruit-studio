import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { appendFile, cp, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretBox, openKey } from '@green-fruit/models/text';
import type { Job } from '@green-fruit/shared';
import { vi } from 'vitest';
import { dumpFiles, dumpTables } from '../../../test/support/dump.ts';
import {
  browserOf,
  gfs,
  gfsOk,
  pidsOf,
  processesOf,
  query,
  startGfs,
} from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { KEY, readyToSubmit } from '../../../test/support/magi-home.ts';
import { makeStudio0010, voicesHeard } from '../../../test/support/old-studio.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import { settingsClient } from '../../api/test/support.ts';
import type { PortableRecord } from '../src/backup.ts';
import { agentSocketOf, type Home } from '../src/home.ts';
import { readSecrets } from '../src/settings.ts';

vi.setConfig({ testTimeout: 180_000 });

const tablesOf = async (home: Home) => (await dumpTables((sql) => query(home, sql))).tables;
const filesOf = (home: Home) => dumpFiles(home.media, (path) => path.startsWith('.'));
const madeIn = (output: string) => /^ {2}(\/.+)$/m.exec(output)?.[1] ?? '';
const readRecord = (backup: string) =>
  JSON.parse(readFileSync(join(backup, 'backup.json'), 'utf8')) as PortableRecord;
async function signedIn(home: Home) {
  const browser = browserOf(home);
  await browser.signIn();
  return settingsClient(browser as unknown as Parameters<typeof settingsClient>[0]);
}

test.concurrent('搬到新电脑：每一行、每个文件都一样，密钥解得开，直接能用；旧的不再启动，写明还用它才行', async ({
  emptyHome,
  expect,
}) => {
  // 从 0010 搬过来的那一份，什么都有一点：任务、候选、供应商、视频。
  const old = await emptyHome('旧 电脑');
  const source = await makeStudio0010({ MODEL_ALLOWED_HOSTS: '127.0.0.1:11434' });
  await gfsOk(old.root, ['setup', '--from-docker', source.directory]);
  await source.pool.end();
  await rm(source.directory, { recursive: true });
  const me = await signedIn(old);
  for (const [name, more] of [
    ['我的 Bedrock', { protocol: 'bedrock', auth: 'aws', region: 'us-east-1' }],
    [
      '自己的机器',
      { protocol: 'self_hosted_magi', auth: 'none', baseUrl: 'http://127.0.0.1:8091' },
    ],
    ['本机的小模型', { protocol: 'openai', auth: 'none', baseUrl: 'http://127.0.0.1:11434/v1' }],
  ] as const) {
    await me.post('/api/providers', { requestId: crypto.randomUUID(), name, ...more });
  }
  // 归档的和删掉了的也一起带走。
  const [shelved, gone] = [await me.newWork(), await me.newWork()];
  await me.post('/api/works/archive', { workIds: [shelved.id, gone.id] });
  expect(
    (await me.send('POST', `/api/works/${gone.id}/deletion`, { body: { name: gone.name } }))
      .statusCode,
  ).toBe(204);
  await appendFile(old.options, 'AWS_PROFILE=my-secret-profile\n');
  await voicesHeard(old, expect);
  await query(
    old,
    `with work as (select id from works order by id limit 1),
       session as (insert into agent_sessions (client, client_version, ended_at)
         values ('claude-code', '1', now()) returning id),
       step as (insert into agent_activities (id, session_id, tool, status, summary, quote, answer)
         select uuidv7(), id, 'generate', 'done', '提了一份', '', '' from session returning id),
       given as (insert into agent_allowances (work_id, limit_cents, includes_free, granted_by)
         select work.id, 500, false, users.id from work, (select id from users limit 1) users)
     insert into agent_approvals (work_id, activity_id, kind, requests, targets, items, details, cents, fingerprint)
       select work.id, step.id, 'submit', '[]', '{segment:1}', '[]', '[]', 150, 'x' from work, step`,
  );
  const before = { tables: await tablesOf(old), files: await filesOf(old) };
  expect([before.tables.agent_allowances, before.tables.agent_approvals]).toMatchObject([
    { length: 1 },
    { length: 1 },
  ]);

  const usb = await mkdtemp(join(tmpdir(), 'gf-usb-'));
  const asked = await gfs(old.root, ['move', usb]);
  expect([asked.code, asked.output]).toEqual([1, expect.stringContaining('加上 --yes')]);
  expect(pidsOf(old).worker).not.toBe(0);
  const output = await gfsOk(old.root, ['move', usb, '--yes']);
  const moved = madeIn(output);
  expect(moved).toContain(usb);
  expect(output).toMatch(/我的 Bedrock：用原来那台电脑自己的 AWS 身份连接/);
  expect(output).toMatch(/自己的机器：是你自己部署的机器，地址是 http:\/\/127\.0\.0\.1:8091/);
  expect(output).toMatch(/本机的小模型：地址是/);
  expect(output).toMatch(/AWS 的设置：AWS_PROFILE/);
  expect(output).not.toMatch(/my-secret-profile|sk-sand/);
  // 恢复时会收回和作废的，两边都要说。
  const ended =
    /为了不重复花钱，给 agent 的 1 笔额度会收回，要重新给；“等你批准”的 1 份会作废，要让 agent 重新提/;
  expect(output).toMatch(ended);
  expect(output).toMatch(/我的 Bedrock：是国外的服务。/);
  expect(readRecord(moved)).toMatchObject({ format: 2, isMove: true, works: 4 });
  expect(readdirSync(moved)).not.toContain('db');
  for (const path of ['secrets.json', 'tables/providers.jsonl', 'backup.json']) {
    expect(statSync(join(moved, path)).mode & 0o077, path).toBe(0);
  }

  // 旧的：全部停了，怎么启动都不行，网页和 agent 的门都没有开。
  const refused = async (...args: string[]) => {
    const { code, output: said } = await gfs(old.root, args);
    expect([code, said]).toEqual([1, expect.stringContaining('已经搬到别的电脑去了')]);
    expect(processesOf(old.root)).toEqual([]);
  };
  expect(processesOf(old.root)).toEqual([]);
  await refused('start');
  await refused('status');
  await refused('import', '/nowhere');
  await gfs(old.root, ['supervise']);
  expect(processesOf(old.root)).toEqual([]);
  expect(existsSync(agentSocketOf(old))).toBe(false);
  await refused('restore', moved, '--yes');

  // 新的：拷过来时 Mac 多放了几个文件。
  const copied = join(usb, '拷过来的');
  await cp(moved, copied, { recursive: true });
  await writeFile(join(copied, '.DS_Store'), 'x');
  await writeFile(join(copied, 'media/._x'), 'x');
  const fresh = await emptyHome('新 电脑');
  const installed = await gfsOk(fresh.root, ['setup', '--from-backup', copied]);
  expect(installed).toContain('有 4 部作品。每张表的条数和内容、每个文件都核对过');
  expect(installed).toMatch(/我的 Bedrock：.*本机的小模型：.*自己的机器：/s);
  expect(installed).not.toContain('还能启动');
  expect(installed).toMatch(ended);
  // 除了刚才说的那两样，每一行都一样。
  expect({ tables: await tablesOf(fresh), files: await filesOf(fresh) }).toEqual({
    ...before,
    tables: {
      ...before.tables,
      agent_allowances: [expect.not.stringContaining('"ended_at":null')],
      agent_approvals: [expect.stringContaining('"status":"void"')],
    },
  });
  expect(readFileSync(fresh.options, 'utf8')).toBe(readFileSync(old.options, 'utf8'));
  const [provider] = await query(fresh, `select * from providers where protocol = 'sand_ai'`);
  const box = createSecretBox(readSecrets(fresh).secretsKey);
  expect(openKey(provider as never, box)).toEqual({ key: 'sk-sand-very-secret-7f3a' });
  expect((await browserOf(fresh).signIn()).statusCode).toBe(200);
  expect((await gfs(fresh.root, ['setup', '--from-backup', copied])).code).toBe(1);

  // 用了几天，又搬回来：旧的上面不用写明。
  await (await signedIn(fresh)).newWork();
  const back = madeIn(await gfsOk(fresh.root, ['move', '--yes']));
  // 都收回过了，不再说。
  expect(await gfsOk(old.root, ['restore', back, '--yes'])).not.toContain('不重复花钱');
  await gfsOk(old.root, ['start']);
  expect((await tablesOf(old)).works).toHaveLength(6);
  // 新电脑那边要是还用，要写明。
  expect((await gfs(fresh.root, ['start'])).code).toBe(1);
  expect(await gfsOk(fresh.root, ['start', '--use-this-one'])).toContain('以后还是用这一套');
  await gfsOk(fresh.root, ['stop']);
  await gfsOk(fresh.root, ['start']);
  await rm(usb, { recursive: true });
});

test.concurrent('有没做完的真实任务时不做，照常运行；做完之后才行。两边不会都去取', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const fake = await startSandAi({ key: KEY });
  try {
    const { me, shot, newShot } = await readyToSubmit(home, fake);
    const waitFor = (job: Job, status: string) =>
      expect.poll(async () => (await me.readJob(job.id)).status, { timeout: 40_000 }).toBe(status);
    fake.state.progress = ['queued'];
    const sent = await me.submitVideo(shot);
    await waitFor(sent, 'submitted');
    fake.next('create', ({ reply }) =>
      reply(400, { code: 'insufficient_credits', message: '', details: {} }),
    );
    const waiting = await me.submitVideo(await newShot());
    await expect
      .poll(async () => (await me.readJob(waiting.id)).problem, { timeout: 40_000 })
      .toContain('余额');
    const pids = pidsOf(home);
    for (const args of [
      ['move', '--yes'],
      ['backup', '--portable'],
    ]) {
      const { code, output } = await gfs(home.root, args);
      expect([code, output]).toEqual([
        1,
        expect.stringMatching(/2 个真实任务没有做完.*1 个还没有交上去.*1 个已经交上去了/s),
      ]);
    }
    // 没有停过，也没有当成搬走了。
    expect(pidsOf(home)).toEqual(pids);
    expect(existsSync(home.moved) || existsSync(home.backups)).toBe(false);

    fake.state.progress = ['succeeded'];
    await waitFor(sent, 'succeeded');
    await me.post(`/api/jobs/${waiting.id}/cancel`, {});
    await waitFor(waiting, 'cancelled');
    // 只是先试试：做完照常运行，说明两边不要都用。
    const copy = await gfsOk(home.root, ['backup', '--portable']);
    expect(copy).toContain('用 gfs move');
    expect(pidsOf(home).worker).not.toBe(0);
    expect(await gfsOk(home.root, ['restore'])).toContain('哪种电脑都能用');
    expect(await gfsOk(home.root, ['restore', madeIn(copy), '--yes'])).toContain('以后只用一边');
    const asked = fake.count('query');
    await gfsOk(home.root, ['move', '--yes']);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(fake.count('query')).toBe(asked);
  } finally {
    await fake.stop();
  }
});

test.concurrent('旧版本做的能恢复并升级；没拷全、改过、比程序新的都不用，现在的不动', async ({
  installedHome,
  emptyHome,
  expect,
}) => {
  const home = await installedHome();
  await gfsOk(home.root, ['start']);
  await (await signedIn(home)).newReadyShot({ texts: ['走吧。'] });
  const backup = madeIn(await gfsOk(home.root, ['backup', '--portable']));
  const before = await tablesOf(home);
  const pids = pidsOf(home);
  const recordPath = join(backup, 'backup.json');
  const record = readFileSync(recordPath, 'utf8');
  const refuse = async (expected: string) => {
    const { code, output } = await gfs(home.root, ['restore', backup, '--yes']);
    expect([code, output]).toEqual([1, expect.stringContaining(expected)]);
    expect(pidsOf(home)).toEqual(pids);
    expect(existsSync(home.incoming)).toBe(false);
  };
  const withRecord = async (change: (one: PortableRecord) => void, expected: string) => {
    const changed = JSON.parse(record) as PortableRecord;
    change(changed);
    await writeFile(recordPath, JSON.stringify(changed));
    await refuse(expected);
    await writeFile(recordPath, record);
  };
  const works = join(backup, 'tables/works.jsonl');
  await rename(works, `${works}.gone`);
  await refuse('可能没有复制完整');
  await rename(`${works}.gone`, works);
  const [media = ''] = readdirSync(join(backup, 'media'));
  await appendFile(join(backup, 'media', media), 'x');
  await refuse('和备份时不一样');
  await writeFile(join(backup, 'media', media), readFileSync(join(home.media, media)));
  await withRecord((one) => one.migrations.push('9999_future'), '请先更新 studio');
  await withRecord((one) => {
    const table = one.tables.find(({ name }) => name === 'works');
    if (table) table.digest = '0'.repeat(32);
  }, 'works 这张表恢复之后和备份时的不一样');
  await withRecord((one) => {
    const table = one.tables.find(({ name }) => name === 'works');
    if (table) table.columns += ', extra text';
  }, '结构不一样（works）');
  await withRecord((one) => Object.assign(one, { format: 3 }), '请先更新 studio');
  expect(await tablesOf(home)).toEqual(before);

  // 恢复到一半被强行结束，原来的照常能用，再来一次就好。
  const restoring = startGfs(home.root, ['restore', backup, '--yes']);
  await expect.poll(() => existsSync(join(home.incoming, 'db')), { timeout: 30_000 }).toBe(true);
  restoring.child.kill('SIGKILL');
  await restoring.finished;
  await gfsOk(home.root, ['restore', backup, '--yes']);
  expect(await tablesOf(home)).toEqual(before);

  // 做到一半没有做成：照原样启动，没有锁住。
  const file = join(home.root, 'file');
  await writeFile(file, '');
  expect((await gfs(home.root, ['move', join(file, 'x'), '--yes'])).output).toContain('建不了目录');
  await query(home, 'create table numbered (id int generated always as identity)');
  const failed = await gfs(home.root, ['move', '--yes']);
  expect([failed.code, failed.output]).toEqual([1, expect.stringContaining('自动编号')]);
  expect(pidsOf(home).worker).not.toBe(0);
  expect(existsSync(home.moved)).toBe(false);
  expect(readdirSync(home.backups).filter((name) => name.endsWith('.unfinished'))).toEqual([]);

  // 装的时候写错了目录。
  const other = await emptyHome();
  const wrong = await gfs(other.root, ['setup', '--from-backup', '/nowhere']);
  expect([wrong.code, wrong.output]).toEqual([1, expect.stringContaining('不是 studio 的备份')]);
  expect(existsSync(other.data)).toBe(false);
});
