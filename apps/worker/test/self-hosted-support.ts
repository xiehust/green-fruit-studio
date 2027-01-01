import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudioVideo } from '@green-fruit/media';
import type { Job, Provider, SelfHostedProtocol, Shot } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { type Omni, startOmni } from '../../../test/support/vllm-omni.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { settingsClient } from '../../api/test/support.ts';

export const MODEL = 'self-hosted-magi-2';
const MAGI = { serves: 'magi', protocol: 'self_hosted_magi', model: MODEL } as const;
export const FREE = { costCents: 0, costState: 'settled' };
export const RELEASED = { costCents: 0, costState: 'released' };

/** 用假的 vLLM-Omni，从提交走到保存。后台是真实的进程，每个用例有自己的数据库、机器和一个可以提交的镜头。 */
export function selfHostedForEachTest({
  serves,
  protocol,
  model,
}: {
  serves: 'magi' | 'h3';
  protocol: SelfHostedProtocol;
  model: string;
} = MAGI) {
  // 有几条要启动三次后台，再做几段视频和声音，机器忙时会比平常慢两三倍。真的停住了，里面每一步等的时间会先到。
  vi.setConfig({ testTimeout: 120_000 });
  const context = {} as {
    omni: Omni;
    studio: Studio;
    me: ReturnType<typeof settingsClient>;
    provider: Provider;
    shot: Shot;
  };
  let worker: Worker | null = null;
  let output = '';

  /** 平常等得足够久，不会因为机器忙就不等了。 */
  const start = async (giveUpMs = 60_000) => {
    worker = await startWorker(context.studio, {
      env: { SELF_HOSTED_POLL_MS: '50', SELF_HOSTED_GIVE_UP_MS: String(giveUpMs) },
    });
  };
  async function stop(how: 'stop' | 'kill' = 'stop') {
    await worker?.[how]();
    output += worker?.output() ?? '';
    worker = null;
  }
  async function choose({ id, segment }: Shot, videoModel = model) {
    const { me } = context;
    const { videoModel: replaces } = (await me.readShot(id)).segment;
    await me.post(`/api/segments/${segment.id}/video-model`, { videoModel, replaces });
  }

  /** 给这个镜头的第一句台词上传录音。 */
  async function record(own: Shot, seconds = 1.5) {
    const [line] = (await context.me.shotJobs(own.id)).lines;
    if (!line) throw new Error('没有台词');
    const query = new URLSearchParams({
      requestId: crypto.randomUUID(),
      fingerprint: line.fingerprint,
    });
    const response = await context.me.send(
      'POST',
      `/api/lines/${line.lineId}/recordings?${query}`,
      {
        body: await makeRecording({ seconds }),
        headers: { 'content-type': 'application/octet-stream' },
      },
    );
    expect(response.statusCode, response.body).toBe(204);
  }

  beforeEach(async () => {
    const omni = await startOmni({ serves });
    context.omni = omni;
    output = '';
    // 不在 MODEL_ALLOWED_HOSTS 里放行，也没有主密钥：本机的地址直接能用，密钥可以没有。
    context.studio = await startStudio();
    const me = settingsClient(await context.studio.signedIn('owner', 'admin'));
    context.me = me;
    context.provider = await me.post<Provider>('/api/providers', {
      requestId: crypto.randomUUID(),
      name: '我的机器',
      protocol,
      auth: 'none',
      baseUrl: omni.url,
    });
    context.shot = (await me.newReadyShot()).shot;
    await choose(context.shot);
  });
  afterEach(async () => {
    const { studio, omni } = context;
    await stop();
    // 机器的原文可能带着请求内容和里面的路径，不能留下来。
    expect(output).not.toMatch(/secret-in/);
    const { rows } = await studio.pool.query('select row_to_json(t)::text as line from jobs t');
    expect(rows.map(({ line }) => line).join('')).not.toMatch(/secret-in/);
    await studio.stop();
    await omni.stop();
  });

  return {
    context,
    start,
    stop,
    choose,
    record,
    wait: (job: Pick<Job, 'id'>, status: Job['status'], timeoutMs?: number) =>
      waitForJob(context.me.readJob, job.id, status, timeoutMs),
    until: async (job: Pick<Job, 'id'>, isReady: (job: Job) => boolean) => {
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
    act: (job: Pick<Job, 'id'>, action: string, body: object = {}) =>
      context.me.send('POST', `/api/jobs/${job.id}/${action}`, { body }),
  };
}

/** 一段声音有多少秒。 */
export async function secondsOf(bytes: Buffer): Promise<number> {
  const path = join(tmpdir(), `green-fruit-${crypto.randomUUID()}.wav`);
  await writeFile(path, bytes);
  return (await inspectAudioVideo(path)).durationMs / 1000;
}
