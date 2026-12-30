import { migrateToLatest } from '@green-fruit/db';
import {
  type EpisodeProgress,
  type Home,
  SAMPLE_SCRIPT,
  type Shot,
  shotsOf,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { expect, onTestFinished, test } from 'vitest';
import { imageClient } from '../../../test/support/image-settings.ts';
import { runBreakdowns, scriptClient } from '../../../test/support/script-client.ts';
import { startStudio } from '../../../test/support/studio.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { completeJobs, settingsClient } from './support.ts';

/** 退回到 0012 之前的样子，已有的数据都留着。 */
async function revertRescripts(db: Kysely<never>) {
  await sql`drop table rescripts, partial_breakdowns`.execute(db);
  await sql`alter table episodes drop column script_episode_id`.execute(db);
  await sql`alter table shot_sources drop column action, drop column former`.execute(db);
  await sql`alter table shot_sources alter column breakdown_id set not null`.execute(db);
  await sql`
    alter table shots alter constraint shots_work_id_scene_id_segment_id_fkey not deferrable
  `.execute(db);
  await sql`delete from kysely_migration where name = '0012_rescripts'`.execute(db);
}

/** 退回到 0010 之前的样子，已有的数据都留着。 */
async function revertHome(db: Kysely<never>) {
  await revertRescripts(db);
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
  await sql`delete from kysely_migration
    where name in ('0010_home', '0011_segments_and_held_jobs')`.execute(db);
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
  expect(await migrateToLatest(studio.db)).toEqual([
    '0010_home',
    '0011_segments_and_held_jobs',
    '0012_rescripts',
  ]);
  expect(await read()).toEqual(before);

  // 升级之后照样能改、能记下时间。
  await me.saveShot(await me.readShot(expired.id), { action: '抬头' });
  expect((await read()).progress.shots[1]?.stage).toBe('selected');
});

test('以前确认的集，升级之后也能换剧本：补上用的是哪份剧本，和每个镜头原来的动作', async () => {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const client = await studio.signedIn('owner', 'admin');
  const [me, settings] = [scriptClient(client), settingsClient(client)];
  const work = await me.newWork();
  const script = (await me.paste(work.id, SAMPLE_SCRIPT.text)).episodes[0]?.id ?? '';
  await me.submit(work.id, [script]);
  await runBreakdowns(studio);
  const draft = await me.latest(script);
  const [shot] = shotsOf(draft.content);
  // 有一个在拆分稿里改写过；确认之后又改了一个，删了头一个。
  const episode = await me.confirm(
    await me.edit(draft, {
      type: 'edit_shot',
      shotId: shot?.id ?? '',
      changes: { action: '主人改写过的动作' },
    }),
  );
  const [first, second, third] = episode.scenes.flatMap((scene) => scene.shots);
  await settings.saveShot(await settings.readShot(third?.id ?? ''), { action: '确认之后改的' });
  await me.send('DELETE', `/api/shots/${second?.id}`);

  const read = async () => ({
    sources: await studio.db.selectFrom('shot_sources').selectAll().orderBy('shot_id').execute(),
    episodes: await studio.db.selectFrom('episodes').selectAll().execute(),
  });
  const before = await read();
  const actionOf = (id: string | undefined) =>
    before.sources.find((source) => source.shot_id === id)?.action;
  expect(actionOf(first?.id)).toBeNull();
  expect(actionOf(third?.id)).toBe(third?.action);
  expect(before.episodes[0]?.script_episode_id).toBe(script);

  await revertRescripts(studio.db as unknown as Kysely<never>);
  expect(await migrateToLatest(studio.db)).toEqual(['0012_rescripts']);
  // 只是补上没有记的，不算又改过这一集。
  expect(await read()).toEqual(before);
});

test('去掉 Bedrock 出图之后：以前选来整理英文的语言模型能删，等着批准的“再试”作废', async () => {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const me = settingsClient(await studio.signedIn('owner', 'admin'));
  const work = await me.newWork();
  const text = await chooseTextModel(me, { baseUrl: 'https://models.example.com/v1' });
  // 退回到升级之前：整理英文单独选了模型，还有一份等着批准的再试。
  await studio.pool.query(`
    delete from kysely_migration where name = '0026_drop_bedrock_images';
    update purpose_models set model_id = null;
    insert into purpose_models (purpose, model_id, save_id)
      select 'image_prompt', id, uuidv7() from text_models;
    with session as (
      insert into agent_sessions (client, client_version) values ('codex', '1') returning id
    ), activity as (
      insert into agent_activities (id, session_id, work_id, tool, status, summary, quote, answer)
      select uuidv7(), id, '${work.id}', 'change_jobs', 'done', '提了一份', '再试', '好'
      from session returning id
    )
    insert into agent_approvals
      (work_id, activity_id, kind, requests, targets, items, details, cents, fingerprint)
      select '${work.id}', id, 'retry', '[]', '{job:1}', '[]', '[]', 56, 'x' from activity`);
  expect((await me.send('DELETE', `/api/providers/${text.providerId}`)).statusCode).toBe(409);
  expect(await migrateToLatest(studio.db)).toEqual(['0026_drop_bedrock_images']);
  expect((await me.send('DELETE', `/api/providers/${text.providerId}`)).statusCode).toBe(204);
  const { rows } = await studio.pool.query('select status, reason from agent_approvals');
  expect(rows).toEqual([{ status: 'void', reason: expect.stringContaining('不能再试') }]);
});

test('以前出图时选过的底图，升级之后还在；自动选的、改回自动的不算；首页的先后不变', async () => {
  const studio = await startStudio();
  onTestFinished(() => studio.stop());
  const me = settingsClient(await studio.signedIn('owner', 'admin'));
  const work = await me.newWork();
  await me.setBudget(work.id, 10_000);
  const character = await me.newCharacter(work.id);
  const coat = { figure: 'woman', outfit: 'coat', hair: 'long' };
  const [picked, back, never] = [
    await me.newLook(character.id, '选过'),
    await me.newLook(character.id, '改回自动'),
    await me.newLook(character.id, '没有出过'),
  ];
  for (const look of [picked, back]) {
    const images = imageClient(me, look);
    await images.pickSheet(coat);
    await images.generate();
  }
  const images = imageClient(me, back);
  await images.pickSheet(null);
  await images.generate();
  const times = async () =>
    (await studio.pool.query('select id, updated_at from looks order by id')).rows;
  await studio.pool.query(`
    alter table looks drop column picked_sheet;
    delete from kysely_migration where name = '0029_picked_sheet'`);
  const before = await times();
  expect(await migrateToLatest(studio.db)).toEqual(['0029_picked_sheet']);
  expect(await times()).toEqual(before);
  const sheets = [picked, back, never].map(
    async (look) => (await imageClient(me, look).read()).draft.picked,
  );
  expect(await Promise.all(sheets)).toEqual([coat, null, null]);
});
