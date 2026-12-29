import type { Rescript, RescriptDecision, RescriptPreview } from '@green-fruit/shared';
import { expect, onTestFinished, test } from 'vitest';
import { countQueries } from '../../../test/support/count-queries.ts';
import { runBreakdowns, scriptClient } from '../../../test/support/script-client.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

/** 开发机上对照约 0.3 秒、预览约 0.6 秒。CI 的机器慢得多，所以放宽。 */
const LIMIT_MS = 4000;

/** 一集有这么多镜头、每段 6 个候选，每一句台词都改过。 */
async function measure(count: number) {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const client = await studio.signedIn('owner', 'admin');
  const [me, settings] = [scriptClient(client), settingsClient(client)];
  const lines = Array.from(
    { length: count },
    (_, index) => `阿栀：这是第 ${index + 1} 句台词，要慢慢地说完。`,
  );
  const script = ['第 1 集 长', '1-1 旧站台 夜 外', ...lines];
  const work = await me.newWork();
  await settings.setBudget(work.id, 1_000_000);
  const old = (await me.paste(work.id, script.join('\n'))).episodes[0]?.id ?? '';
  await me.submit(work.id, [old]);
  await runBreakdowns(studio);
  const episode = await me.confirm(await me.settle(await me.latest(old)));

  const { characters, locations } = await settings.overview(work.id);
  const look = { ...characters[0]?.looks[0], kind: 'look' as const } as never;
  await settings.upload(look, 'front');
  await settings.upload(look, 'side');
  await settings.approve(await settings.upload(look, 'face'));
  const place = { ...locations[0], kind: 'location' as const } as never;
  await settings.approve(await settings.upload(place, 'wide'));
  const ids = episode.scenes.flatMap((scene) => scene.shots.map((shot) => shot.id));
  expect(ids).toHaveLength(count);
  const first = await settings.readShot(ids[0] ?? '');
  await settings.saveShot(first, { durationMs: 6000, lines: [] });
  const { id: jobId } = await settings.submitVideo(first);
  await completeJobs(studio);
  await settings.saveShot(await settings.readShot(first.id), { lines: first.lines });
  // 每段都放上 6 个这样的候选。
  await studio.pool.query(
    `with source as (select * from jobs where id = $1), added as (
       insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
         segment_id, shot_id, shot_number, input, estimated_cents, cost_cents, cost_state, status,
         video_mode, provider_job_id, created_by)
       select gen_random_uuid(), '', source.work_id, 'video', source.model, source.model_label,
         true, shots.segment_id, shots.id, shots.number, source.input, 100, 100, 'settled',
         'succeeded', source.video_mode, gen_random_uuid()::text, source.created_by
       from source cross join shots cross join generate_series(1, 6)
       where shots.work_id = source.work_id returning id, work_id)
     insert into job_files (work_id, job_id, role, position, media_id)
     select added.work_id, added.id, 'result', 1,
       (select media_id from job_files where job_id = $1 and role = 'result') from added`,
    [jobId],
  );

  const changed = script.map((one) => one.replace('慢慢地', '赶快')).join('\n');
  const next = (await me.paste(work.id, changed)).episodes[0]?.id ?? '';
  const url = `/api/episodes/${episode.id}/rescript`;
  let seen: Rescript | undefined;
  const queries = await countQueries(async () => {
    seen = (await me.send('GET', `${url}?scriptEpisodeId=${next}`)).json();
  });
  const decisions = (seen?.plan.changes ?? []).map(
    ({ key }): RescriptDecision => ({ key, choice: 'follow' }),
  );
  const at = performance.now();
  await me.send('GET', `${url}?scriptEpisodeId=${next}`);
  const compared = performance.now();
  const response = await me.send('POST', `${url}/preview`, {
    body: { scriptEpisodeId: next, decisions, seen: seen?.fingerprint },
  });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  const { summary } = response.json<RescriptPreview>();
  return {
    ...{ queries, summary, changes: decisions.length },
    ms: { compare: compared - at, preview: performance.now() - compared },
  };
}

test('60 个镜头、每段 6 个候选，对照和预览都不慢，对照的查询次数和只有 3 个镜头时一样', {
  timeout: 90_000,
}, async () => {
  const [small, large] = [await measure(3), await measure(60)];
  expect([small.changes, large.changes]).toEqual([3, 60]);
  expect(large.summary.shots).toHaveLength(60);
  expect(large.queries).toBe(small.queries);
  expect(large.ms.compare).toBeLessThan(LIMIT_MS);
  expect(large.ms.preview).toBeLessThan(LIMIT_MS);
  if (process.env.SHOW_MS) process.stdout.write(`${JSON.stringify(large.ms)}\n`);
});
