import type { Job, JobStatus } from '@green-fruit/shared';
import type pg from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, mediaFiles, settingsClient } from '../../api/test/support.ts';

/**
 * 在各个时刻强行结束后台进程，再启动，确认不重复提交、不丢结果、账目正确。
 * 用数据库的锁让进程准确地停在某一步，而不是靠碰运气的等待。
 */
let studio: Studio;
let worker: Worker | null = null;
let me: ReturnType<typeof settingsClient>;
vi.setConfig({ testTimeout: 60_000 });

beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  await worker?.stop();
  worker = null;
  await studio.stop();
});

/** 锁住一张表，正在写它的进程会停在那里，直到放开。 */
async function lockTable(table: string, mode: 'share' | 'access exclusive') {
  const client: pg.PoolClient = await studio.pool.connect();
  await client.query('begin');
  await client.query(`lock table ${table} in ${mode} mode`);
  return async () => {
    await client.query('rollback');
    client.release();
  };
}
/** 有别的连接正在等我们的锁，说明进程确实停在了那一步。 */
const blocked = (table: string) =>
  expect
    .poll(
      async () => {
        const { rows } = await studio.pool.query(
          `select count(*)::int as count from pg_locks
           where not granted and relation = $1::regclass
             and database = (select oid from pg_database where datname = current_database())`,
          [table],
        );
        return rows[0].count;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);

const crash = async () => {
  await worker?.kill();
  worker = null;
};
const restart = async (options = {}) => {
  worker = await startWorker(studio, options);
};
const wait = (job: Pick<Job, 'id'>, status: JobStatus) => waitForJob(me.readJob, job.id, status);
const requests = () => studio.db.selectFrom('simulated_requests').selectAll().execute();

async function expectFinishedOnce(job: Job, shotId: string) {
  const done = await wait(job, 'succeeded');
  expect(await requests()).toHaveLength(1);
  expect([done.costCents, done.costState]).toEqual([250, 'settled']);
  expect((await me.shotJobs(shotId)).spending.simulated).toEqual({
    reservedCents: 0,
    settledCents: 250,
  });
  const files = await studio.db
    .selectFrom('job_files')
    .selectAll()
    .where('job_id', '=', job.id)
    .where('role', '=', 'result')
    .execute();
  expect(files).toHaveLength(1);
  await expectRecordsHaveFiles(studio);
  return done;
}

test('提交前中断（正在准备素材）：还在排队，重启后只提交一次', async () => {
  const { shot } = await me.newReadyShot();
  const job = await me.submitVideo(shot);
  const release = await lockTable('job_files', 'share');
  await restart();
  await blocked('job_files');
  expect((await me.readJob(job.id)).status).toBe('queued');
  await crash();
  await release();
  expect(await requests()).toHaveLength(0);

  await restart();
  await expectFinishedOnce(job, shot.id);
});

test('请求还没送到供应商时中断：不知道送到没有，标为状态不明，不自动重交', async () => {
  const { shot } = await me.newReadyShot();
  const job = await me.submitVideo(shot);
  const release = await lockTable('simulated_requests', 'share');
  await restart();
  await blocked('simulated_requests');
  expect((await me.readJob(job.id)).status).toBe('submitting');
  await crash();
  // 进程虽然死了，数据库还会接着执行它最后发来的写入。要模拟没有送到，就把那条连接也断开。
  await studio.pool.query(
    `select pg_terminate_backend(pid, 5000) from pg_locks
     where not granted and relation = 'simulated_requests'::regclass`,
  );
  await release();

  await restart();
  const unknown = await wait(job, 'unknown');
  expect([unknown.costCents, unknown.costState]).toEqual([250, 'reserved']);
  // 之后也不会自己变，也不会重新提交。
  await worker?.printed('开始处理任务');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await me.readJob(job.id)).status).toBe('unknown');
  expect(await requests()).toHaveLength(0);
});

test('供应商已经收到、编号还没保存时中断：状态不明，填上编号后接着完成，只提交过一次', async () => {
  const { shot } = await me.newReadyShot();
  await restart({ stepMs: 1000 });
  const job = await me.submitVideo(shot, 'submit_timeout');
  await expect.poll(async () => (await requests()).length, { timeout: 10_000 }).toBe(1);
  expect((await me.readJob(job.id)).status).toBe('submitting');
  await crash();

  await restart();
  const unknown = await wait(job, 'unknown');
  expect([unknown.costCents, unknown.costState]).toEqual([250, 'reserved']);
  const [clue] = (await me.send('GET', `/api/jobs/${job.id}/clues`)).json();
  await me.post(`/api/jobs/${job.id}/resolve`, {
    action: 'provider_id',
    providerJobId: clue.providerJobId,
  });
  await expectFinishedOnce(job, shot.id);
});

test('查询途中中断：重启后接着查，不重新提交', async () => {
  const { shot } = await me.newReadyShot();
  await restart({ stepMs: 1000 });
  const job = await me.submitVideo(shot);
  await wait(job, 'submitted');
  const release = await lockTable('simulated_requests', 'access exclusive');
  await blocked('simulated_requests');
  await crash();
  await release();
  expect((await me.readJob(job.id)).status).toBe('submitted');

  await restart();
  await expectFinishedOnce(job, shot.id);
});

test('下载到一半时中断：费用已结算，重启后重新下载，残片不会当成结果', async () => {
  const { shot } = await me.newReadyShot();
  await restart({ stepMs: 1000 });
  const before = (await mediaFiles(studio)).length;
  const job = await me.submitVideo(shot, 'slow_download');
  await wait(job, 'downloading');
  // 文件已经开始写，但还没有写完，也没有记录。
  await expect
    .poll(async () => (await mediaFiles(studio)).length, { timeout: 10_000 })
    .toBeGreaterThan(before);
  await crash();
  const interrupted = await me.readJob(job.id);
  expect([interrupted.status, interrupted.costCents, interrupted.costState]).toEqual([
    'downloading',
    250,
    'settled',
  ]);

  await restart();
  const done = await expectFinishedOnce(job, shot.id);
  const { records, files } = await expectRecordsHaveFiles(studio);
  expect(files).toBe(records + 1);
  expect(Math.abs((done.result?.durationMs ?? 0) - 5000)).toBeLessThan(100);
});

test('下载完、还没写进数据库时中断：重启后重新下载，结果只有一份', async () => {
  const { shot } = await me.newReadyShot();
  await restart({ stepMs: 500 });
  const job = await me.submitVideo(shot);
  await wait(job, 'submitted');
  const release = await lockTable('media_files', 'share');
  await blocked('media_files');
  await crash();
  await release();
  expect((await me.readJob(job.id)).status).toBe('downloading');
  await restart();
  await expectFinishedOnce(job, shot.id);
});

test('配音途中中断：状态不明，占用预算，不自动重做', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你好。'] });
  await restart({ stepMs: 2000 });
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  await expect.poll(async () => (await requests()).length, { timeout: 10_000 }).toBe(1);
  await crash();
  await restart();
  const unknown = await wait(job, 'unknown');
  expect([unknown.costCents, unknown.costState]).toEqual([1, 'reserved']);
  expect(await requests()).toHaveLength(1);
});

test('供应商返回编号时数据库断开：恢复后编号仍然保存，任务接着完成', async () => {
  const { shot } = await me.newReadyShot();
  await restart({ stepMs: 1500 });
  // 提交要先进到供应商那里，再断开：配音的模拟会在收到之后停一会儿才回答。
  const { shot: speaking } = await me.newReadyShot({ texts: ['好。'] });
  const [speech] = (await me.speak(speaking.id)).jobs as [Job];
  await expect.poll(async () => (await requests()).length, { timeout: 10_000 }).toBe(1);
  await studio.setDatabaseAvailable(false);
  await worker?.printed('还没有保存，1 秒后重试');
  await studio.setDatabaseAvailable(true);
  const saved = await wait(speech, 'succeeded');
  expect([saved.costCents, saved.costState]).toEqual([1, 'settled']);

  // 之后还能照常工作。
  const video = await me.submitVideo(shot);
  await waitForJob(me.readJob, video.id, 'succeeded');
  expect(await requests()).toHaveLength(2);
});

test('同时有两个后台进程时只有一个工作；它死掉后另一个接手', async () => {
  const { shot } = await me.newReadyShot();
  await restart();
  await worker?.printed('开始处理任务');
  const standby = await startWorker(studio);
  try {
    await standby.printed('另一个后台任务进程正在运行');
    const first = await me.submitVideo(shot);
    await wait(first, 'succeeded');
    await crash();
    await standby.printed('开始处理任务');
    const second = await me.submitVideo(shot);
    await wait(second, 'succeeded');
    expect(await requests()).toHaveLength(2);
  } finally {
    await standby.stop();
  }
});

test('收到 SIGTERM 时等已经发出的提交有了结果再退出，不会变成状态不明', async () => {
  const { shot } = await me.newReadyShot({ texts: ['好。'] });
  await restart({ stepMs: 1500 });
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  await expect.poll(async () => (await requests()).length, { timeout: 10_000 }).toBe(1);
  expect(await worker?.stop()).toEqual([0, null]);
  worker = null;
  expect((await me.readJob(job.id)).status).toBe('succeeded');
});

test('配音已经付费、文件还没保存好时中断：重启后用留下的内容接着保存，不重新合成', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你好。'] });
  const release = await lockTable('media_files', 'share');
  await restart();
  const [job] = (await me.speak(shot.id)).jobs as [Job];
  await blocked('media_files');
  expect(await me.readJob(job.id)).toMatchObject({
    status: 'downloading',
    costCents: 1,
    costState: 'settled',
  });
  await crash();
  await release();
  await restart();
  const done = await wait(job, 'succeeded');
  expect(done.costCents).toBe(1);
  expect(await requests()).toHaveLength(1);
  expect(await studio.db.selectFrom('received_results').selectAll().execute()).toEqual([]);
});

test('忙的时候数据库连接反复断开：后台进程不退出，任务都正常完成，只提交一次', async () => {
  const { shot } = await me.newReadyShot({ texts: ['一。', '二。', '三。'] });
  const { shot: silent } = await me.newReadyShot();
  await restart({ stepMs: 500 });
  const speeches = (await me.speak(shot.id)).jobs;
  const video = await me.submitVideo(silent);
  const disconnect = () =>
    studio.pool.query(
      `select pg_terminate_backend(pid) from pg_stat_activity
       where datname = current_database() and pid <> pg_backend_pid()`,
    );
  for (let count = 0; count < 15; count += 1) {
    await disconnect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (const job of [...speeches, video]) {
    // 断开时如果正在提交，会变成状态不明：模拟供应商和我们用同一个数据库，它也断了。其余都要完成。
    await expect
      .poll(async () => (await me.readJob(job.id)).status, { timeout: 20_000 })
      .toBeOneOf(['succeeded', 'unknown']);
  }
  expect(worker?.output()).not.toContain('Unhandled');
  expect((await requests()).length).toBeLessThanOrEqual(4);
  expect(await worker?.stop()).toEqual([0, null]);
  worker = null;
});
