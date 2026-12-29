import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type { Allowance, Approval, Provider } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { settingsClient } from './support.ts';

const KEY = 'sk-sand-very-secret-7f3a';
const SECRETS_KEY = 'ab'.repeat(32);

test('批准一次、给一次额度，一集做到全部选用：供应商收到的正好是同意过的那几次', async () => {
  const fake = await startSandAi({ key: KEY });
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY });
  const studio = await startStudio({ config: { models } });
  const worker = await startWorker(studio, { env: { ...fake.env, SECRETS_KEY } });
  try {
    const me = settingsClient(await studio.signedIn('owner', 'admin'));
    await me.post<Provider>('/api/providers', {
      ...{ requestId: crypto.randomUUID(), name: 'Sand.ai', protocol: 'sand_ai' },
      ...{ auth: 'bearer', key: KEY },
    });
    const { shot, scene, episode, work } = await me.newReadyShot();
    const shots = [shot];
    for (const action of ['转身', '低头']) {
      shots.push(await me.saveShot(await me.newShot(scene.id), { cast: shot.cast, action }));
    }
    const agent = await connectAgent(studio);
    const make = (own: typeof shots, owner_words: string) =>
      agent.use('generate', {
        scope: { kind: 'segments', ids: own.map(({ segment }) => segment.id) },
        ...{ videoModel: 'magi-2', mode: 'realtime', owner_words },
      });
    const wait = async (batchId: string) => {
      const said = await agent.use('check_jobs', { batchId, waitSeconds: 50 });
      expect(said.text).toContain('都做好了');
    };

    const { data: asked } = await make(shots.slice(0, 1), '先出一个看看');
    expect(fake.generations.size).toBe(0);
    const { fingerprint } = (
      await me.send('GET', `/api/approvals/${asked.approvalId}`)
    ).json<Approval>();
    await me.post(`/api/approvals/${asked.approvalId}/approve`, {
      fingerprint,
      grant: { terms: { cents: 500, expiresAt: null, includesFree: false }, seen: null },
    });
    await wait((await agent.use('check_approval', { approvalId: asked.approvalId })).data.batchId);
    const { data: spent } = await make(shots.slice(1), '不错，剩下的也这样做');
    expect(spent.allowanceLeft).toBe('0.00 元');
    await wait(spent.batchId);

    for (const { id } of shots) {
      const { candidates } = await me.shotJobs(id);
      expect(candidates).toHaveLength(1);
      await agent.use('choose_candidate', {
        videos: [{ shotId: id, number: 1, jobId: candidates[0]?.jobId }],
        owner_words: '就用这个',
      });
    }
    const progress = await me.send('GET', `/api/episodes/${episode.id}/progress`);
    expect(progress.json().shots.map((one: { stage: string }) => one.stage)).toEqual(
      shots.map(() => 'selected'),
    );
    expect(fake.generations.size).toBe(3);
    const [allowance] = (await me.send('GET', '/api/allowances')).json<Allowance[]>();
    expect(allowance).toMatchObject({ work: { id: work.id }, usedCents: 500, leftCents: 0 });
  } finally {
    await worker.stop();
    await studio.stop();
    await fake.stop();
  }
}, 90_000);
