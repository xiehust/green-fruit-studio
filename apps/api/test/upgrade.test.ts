import type { EpisodeProgress, Home, Shot } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { expect, onTestFinished, test } from 'vitest';
import * as homeMigration from '../../../packages/db/src/migrations/0010_home.ts';
import * as segmentsAndHeldJobs from '../../../packages/db/src/migrations/0011_segments_and_held_jobs.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

/** 退回到 0010 之前的样子，已有的数据都留着。 */
async function revertHome(db: Kysely<never>) {
  await sql`alter table segments drop column retired_shots, drop column model_from_merge`.execute(
    db,
  );
  await sql`alter table jobs drop column paused_at, drop column confirm_reasons,
    drop column confirmed_key`.execute(db);
  await sql`drop function set_updated_at() cascade`.execute(db);
  await sql`drop table dismissed_reminders`.execute(db);
  await sql`alter table jobs drop column snapshot_hash`.execute(db);
  for (const table of [
    'characters',
    'looks',
    'locations',
    'episodes',
    'scenes',
    'segments',
    'shots',
  ]) {
    await sql`alter table ${sql.table(table)} drop column updated_at`.execute(db);
  }
}

test('已有作品的旧数据库升级之后，首页和进度和升级之前一样', async () => {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const me = settingsClient(await studio.signedIn('owner', 'admin'));
  const story = await me.newReadyShot({ texts: ['你来了。'] });
  const { episode, scene, shot, character, look } = story;
  const more = async () =>
    me.saveShot(await me.newShot(scene.id), {
      cast: [{ characterId: character.id, lookId: look.id }],
      action: '抬头',
    });
  const select = (target: Shot, jobId: string) =>
    me.send('POST', `/api/segments/${target.segment.id}/selection`, {
      body: { jobId, replaces: null },
    });
  await me.speak(shot.id);
  await completeJobs(studio);
  const [expired, waiting] = [await more(), await more()];
  await more();
  const jobs = [
    await me.submitVideo(shot),
    await me.submitVideo(expired),
    await me.submitVideo(waiting),
  ];
  await completeJobs(studio);
  await select(shot, jobs[0]?.id ?? '');
  await select(expired, jobs[1]?.id ?? '');
  await me.saveShot(await me.readShot(expired.id), { action: '低头' });
  await me.submitVideo(waiting);

  const read = async () => {
    const home = (await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z')).json<Home>();
    const progress = await me.send('GET', `/api/episodes/${episode.id}/progress`);
    return {
      // 以前没有记改动的时间，只有这一项会不同。
      home: { ...home, works: home.works.map(({ changedAt, ...work }) => work) },
      progress: progress.json<EpisodeProgress>(),
    };
  };
  const before = await read();
  expect(before.progress.shots.map(({ stage }) => stage)).toEqual([
    'selected',
    'expired',
    'to_select',
    'not_generated',
  ]);

  await revertHome(studio.db as unknown as Kysely<never>);
  expect((await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z')).statusCode).toBe(500);
  // 之后的迁移都还在，所以只重做这两条。和真正执行时一样，放在一次事务里。
  for (const { up } of [homeMigration, segmentsAndHeldJobs]) {
    await studio.db.transaction().execute((trx) => up(trx as unknown as Kysely<unknown>));
  }
  expect(await read()).toEqual(before);

  // 升级之后照样能改、能记下时间。
  await me.saveShot(await me.readShot(expired.id), { action: '抬头' });
  expect((await read()).progress.shots[1]?.stage).toBe('selected');
});
