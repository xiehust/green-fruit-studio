import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { type Provider, SAMPLE_SCRIPT } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { scriptClient } from '../../../test/support/script-client.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { startWorker } from '../../../test/support/worker.ts';

test('拆剧本写着交给自己的机器、实际用收费的语言模型：没有批准写不进数据库，后台也就不会去请它', async () => {
  const asked: string[] = [];
  const model = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    response.writeHead(400).end('{}');
  });
  await new Promise<void>((listening) => model.listen(0, '127.0.0.1', listening));
  const host = `127.0.0.1:${(model.address() as AddressInfo).port}`;
  const env = { MODEL_ALLOWED_HOSTS: host };
  const studio = await startStudio({ config: { models: modelRuntimeFromEnv(env) } });
  try {
    const client = await studio.signedIn('owner', 'admin');
    const me = scriptClient(client);
    await chooseTextModel(client, { baseUrl: `http://${host}/v1` });
    const added = await client.send('POST', '/api/providers', {
      body: {
        ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
        ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
      },
    });
    const machine = added.json<Provider>();
    const work = await me.newWork();
    const { episodes } = await me.paste(work.id, SAMPLE_SCRIPT.text);
    // 主人自己拆的这一次，照常请收费的模型。
    await me.submit(work.id, [episodes[0]?.id ?? '']);
    const agent = await connectAgent(studio);
    await agent.use('show_owner', { target: { page: 'work', workId: work.id }, message: '看' });
    const insert = (providerId: string | null, modelName: string | null = null) =>
      studio.pool.query(
        `insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
            input, estimated_cents, cost_cents, cost_state, status, created_by, agent_activity_id,
            provider_id, script_episode_id, text_model_id)
          select gen_random_uuid(), '', work_id, kind, coalesce($2, model), model_label, false,
            input, 0, 0, 'reserved', 'queued', created_by,
            (select id from agent_activities limit 1), $1, script_episode_id, text_model_id
          from jobs where agent_activity_id is null`,
        [providerId, modelName],
      );
    await expect(insert(null)).rejects.toThrow('jobs_agent_needs_approval');
    await expect(insert(machine.id)).rejects.toThrow('jobs_agent_needs_approval');
    // 连模型的名字也写成自己机器上的。
    await expect(insert(machine.id, 'self-hosted-magi-2')).rejects.toThrow(
      'jobs_agent_needs_approval',
    );
    const worker = await startWorker(studio, { env });
    try {
      await expect
        .poll(async () => (await studio.pool.query('select status from jobs')).rows, {
          timeout: 15_000,
        })
        .toEqual([{ status: 'failed' }]);
      // 后台真的会去请，请的都是为主人那一个。
      expect(new Set(asked)).toEqual(new Set(['POST /v1/chat/completions']));
    } finally {
      await worker.stop();
    }
  } finally {
    await studio.stop();
    model.close();
  }
});
