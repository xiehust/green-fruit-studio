import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type { Job, Provider, Segment, Shot, VideoMode, Work } from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { change, settingsClient } from '../../api/test/support.ts';

/**
 * 用按官方文档写的假服务器，从提交走到保存。后台是真实的进程，可以在任何一步强行结束。
 * 每个用例有自己的数据库、一个可以提交的镜头，并且选好了 MAGI-2 和生成方式。
 */
export function magiForEachTest(mode: VideoMode) {
  vi.setConfig({ testTimeout: 60_000 });
  const SECRETS_KEY = 'ab'.repeat(32);
  const context = {} as {
    fake: SandAi;
    studio: Studio;
    me: ReturnType<typeof settingsClient>;
    provider: Provider;
    shot: Shot;
  };
  let worker: Worker | null = null;
  let output = '';

  beforeAll(async () => {
    context.fake = await startSandAi({ key: KEY });
  });
  afterAll(() => context.fake.stop());
  beforeEach(async () => {
    const { fake } = context;
    fake.reset();
    output = '';
    const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY });
    context.studio = await startStudio({ config: { models } });
    const me = settingsClient(await context.studio.signedIn('owner', 'admin'));
    context.me = me;
    context.provider = await me.post<Provider>('/api/providers', {
      requestId: crypto.randomUUID(),
      name: 'Sand.ai',
      protocol: 'sand_ai',
      auth: 'bearer',
      key: KEY,
    });
    await pickShot((await me.newReadyShot()).shot);
  });
  afterEach(async () => {
    await stop();
    await expectNoSecrets();
    await context.studio.stop();
  });

  const start = async (env: Record<string, string> = {}) => {
    const all = { ...context.fake.env, SECRETS_KEY, ...env };
    worker = await startWorker(context.studio, { env: all });
  };
  async function stop(how: 'stop' | 'kill' = 'stop') {
    await worker?.[how]();
    output += worker?.output() ?? '';
    worker = null;
  }
  /** 给这个镜头所在的段换模型。 */
  async function choose({ id, segment }: Shot, videoModel: string | null) {
    const { me } = context;
    const { version } = (await me.readShot(id)).segment;
    const response = await me.send('PATCH', `/api/segments/${segment.id}`, {
      body: change(version, { videoModel }),
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Segment>();
  }
  /** 接下来用这个镜头，选好模型和生成方式。 */
  async function pickShot(shot: Shot) {
    const { me } = context;
    context.shot = shot;
    await choose(shot, 'magi-2');
    const url = `/api/works/${shot.work.id}`;
    const { version } = (await me.send('GET', url)).json<Work>();
    const response = await me.send('PATCH', url, { body: change(version, { videoMode: mode }) });
    expect(response.statusCode, response.body).toBe(200);
  }

  /** 密钥、供应商的原文和下载链接，不能留在日志、数据库、接口的回答里。 */
  async function expectNoSecrets() {
    const { studio, me, shot } = context;
    const secret = /sk-sand|secret-in|link-secret/;
    expect(output).not.toMatch(secret);
    expect(studio.logs.join('')).not.toMatch(secret);
    for (const table of ['jobs', 'job_events', 'received_results', 'vendor_assets', 'providers']) {
      const { rows } = await studio.pool.query(
        `select row_to_json(t)::text as line from ${table} t`,
      );
      expect(rows.map(({ line }) => line).join('')).not.toMatch(secret);
    }
    const jobs = await me.send('GET', `/api/shots/${shot.id}/jobs`);
    expect(jobs.body).not.toMatch(secret);
  }

  /** 让假服务器停在某一步，等后台真的走到那里，再强行结束它。accept：假服务器已经收下。 */
  function hold(endpoint: Parameters<SandAi['next']>[0], accept = false) {
    const reached = Promise.withResolvers<void>();
    context.fake.next(endpoint, ({ proceed }) => {
      if (accept) proceed();
      reached.resolve();
    });
    return reached.promise;
  }

  return {
    context,
    start,
    stop,
    choose,
    pickShot,
    hold,
    wait: (job: Pick<Job, 'id'>, status: Job['status']) =>
      waitForJob(context.me.readJob, job.id, status),
    act: (job: Job, action: string, body: object = {}) =>
      context.me.send('POST', `/api/jobs/${job.id}/${action}`, { body }),
    /** 当作早就该有结果了。 */
    makeOverdue: (job: Pick<Job, 'id'>) =>
      context.studio.db
        .updateTable('jobs')
        .set({ overdue_at: new Date(Date.now() - 60_000) })
        .where('id', '=', job.id)
        .execute(),
    /** 等到任务满足条件，返回那时的任务。 */
    until: async (job: Pick<Job, 'id'>, isReady: (job: Job) => boolean): Promise<Job> => {
      let latest = await context.me.readJob(job.id);
      await expect
        .poll(
          async () => {
            latest = await context.me.readJob(job.id);
            return isReady(latest);
          },
          { timeout: 20_000 },
        )
        .toBe(true);
      return latest;
    },
  };
}

export const KEY = 'sk-sand-very-secret-7f3a';
export const messages = (job: Job) => job.events.map((event) => event.message).join(' → ');
