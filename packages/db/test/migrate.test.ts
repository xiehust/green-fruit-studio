import {
  createDatabase,
  migrateExactly,
  migrateToLatest,
  readAppliedMigrations,
} from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import * as first from '../src/migrations/0001_accounts_and_works.ts';
import * as second from '../src/migrations/0002_characters_and_locations.ts';
import * as shots from '../src/migrations/0003_episodes_and_shots.ts';
import * as aliases from '../src/migrations/0004_character_aliases.ts';
import * as tasks from '../src/migrations/0005_jobs.ts';
import * as selections from '../src/migrations/0006_selections.ts';
import * as providers from '../src/migrations/0007_providers.ts';
import * as scripts from '../src/migrations/0008_scripts.ts';
import * as videoModels from '../src/migrations/0009_video_models.ts';
import * as videoDefault from '../src/migrations/0014_video_default.ts';
import * as shotEnglish from '../src/migrations/0034_shot_english.ts';

const { pool } = await createTestDatabase({ migrated: false });
const db = createDatabase(pool);
afterAll(() => db.destroy());

test('同时执行和重复执行迁移都安全，已有数据保留', async () => {
  const [first, second] = await Promise.all([migrateToLatest(db), migrateToLatest(db)]);
  expect([...first, ...second]).toEqual([
    '0001_accounts_and_works',
    '0002_characters_and_locations',
    '0003_episodes_and_shots',
    '0004_character_aliases',
    '0005_jobs',
    '0006_selections',
    '0007_providers',
    '0008_scripts',
    '0009_video_models',
    '0010_home',
    '0011_segments_and_held_jobs',
    '0012_rescripts',
    '0013_images',
    '0014_video_default',
    '0015_self_hosted_video',
    '0016_changes',
    '0017_agent',
    '0018_withdrawn_approvals',
    '0019_agent_approvals',
    '0020_agent_allowances',
    '0021_heard_voices',
    '0022_final_cuts',
    '0023_exports',
    '0024_minimax',
    '0025_revised_prompt',
    '0026_drop_bedrock_images',
    '0027_self_hosted_h3',
    '0028_self_hosted_h3_image',
    '0029_picked_sheet',
    '0030_line_pauses',
    '0031_previz',
    '0032_archived_works',
    '0033_line_delivery',
    '0034_shot_english',
    '0035_location_sound',
    '0036_character_voices',
    '0037_speaking',
    '0038_stages',
    '0039_openings',
    '0040_first_frame',
    '0041_animated_3d',
    '0042_own_machine',
    '0043_imported_videos',
    '0044_music',
    '0045_song_cuts',
  ]);

  await db
    .insertInto('works')
    .values({
      request_id: crypto.randomUUID(),
      name: '青果',
      aspect_ratio: '9:16',
      style_type: 'anime',
      style_description: '',
      budget_limit_cents: null,
      save_id: crypto.randomUUID(),
    })
    .execute();
  expect(await migrateToLatest(db)).toEqual([]);
  expect(await db.selectFrom('works').select('name').execute()).toEqual([{ name: '青果' }]);
});

test('编号小的后合并时，执行过后面一条的数据库也能升级', async () => {
  const { pool: other } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(other);
  const getMigrations = async () => ({ '0014_video_default': videoDefault });
  await new Migrator({ db: upgraded, provider: { getMigrations } }).migrateToLatest();
  const names = await migrateToLatest(upgraded);
  expect(names).toContain('0010_home');
  expect(names).not.toContain('0014_video_default');
  await upgraded.destroy();
});

test('导入视频（0043）合并得比音乐（0044）晚：先执行过 0044 的，升级之后和一次做好的一模一样', async () => {
  const shapeOf = async (one: typeof db) => {
    const { rows } = await sql<{ shape: string }>`
      select pg_get_functiondef(oid) as shape from pg_proc
        where pronamespace = 'public'::regnamespace and prokind = 'f'
      union all
      select conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
        from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n'
      union all
      select pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
      union all
      select indexdef from pg_indexes where schemaname = 'public'
      union all
      select concat_ws(' ', table_name, column_name, data_type, is_nullable, column_default)
        from information_schema.columns where table_schema = 'public'
      order by 1`.execute(one);
    return rows.map(({ shape }) => shape);
  };
  const { pool: whole } = await createTestDatabase();
  const { pool: older } = await createTestDatabase({ migrated: false });
  const [fresh, upgraded] = [createDatabase(whole), createDatabase(older)];
  const all = await readAppliedMigrations(fresh);
  // 从备份恢复时，也是先照备份里记的做出一样的结构，再升级。
  await migrateExactly(
    upgraded,
    all.filter((name) => name !== '0043_imported_videos'),
  );
  expect(await shapeOf(upgraded)).not.toEqual(await shapeOf(fresh));
  expect(await migrateToLatest(upgraded)).toEqual(['0043_imported_videos']);
  expect(await shapeOf(upgraded)).toEqual(await shapeOf(fresh));
  // 升级过的再备份、恢复：记的先后是 0044 在前，照样认得。
  const applied = await readAppliedMigrations(upgraded);
  expect(applied.at(-1)).toBe('0043_imported_videos');
  const { pool: another } = await createTestDatabase({ migrated: false });
  const restored = createDatabase(another);
  await migrateExactly(restored, applied);
  expect(await migrateToLatest(restored)).toEqual([]);
  expect(await shapeOf(restored)).toEqual(await shapeOf(fresh));
  await Promise.all([fresh.destroy(), upgraded.destroy(), restored.destroy()]);
});

test('加别名之前已有的角色，称呼也参加查重', async () => {
  const { pool: empty } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(empty) as unknown as Kysely<unknown>;
  await first.up(upgraded);
  await second.up(upgraded);
  const { rows } = await sql<{ id: string }>`
    insert into works (request_id, save_id, name, aspect_ratio, style_type, style_description)
    values (gen_random_uuid(), gen_random_uuid(), '青果', '9:16', 'anime', '') returning id
  `.execute(upgraded);
  const insert = (name: string, more = sql``, values = sql``) =>
    sql`insert into characters (request_id, save_id, work_id, name, appearance ${more})
        values (gen_random_uuid(), gen_random_uuid(), ${rows[0]?.id}, ${name}, '' ${values})`;
  await insert('阿栀').execute(upgraded);
  await aliases.up(upgraded);
  await expect(
    insert('陆沉', sql`, aliases`, sql`, array['阿栀']`).execute(upgraded),
  ).rejects.toMatchObject({ code: '23505' });
  await upgraded.destroy();
});

test('加视频模型之前已有的任务：视频算实时，配音和拆剧本没有生成方式；两次迁移的限制都还在', async () => {
  const { pool: empty } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(empty);
  const before = [first, second, shots, aliases, tasks, selections, providers, scripts];
  for (const { up } of before) await up(upgraded as unknown as Kysely<unknown>);
  await sql`
    insert into users (id, username, password_hash, role)
      values ('00000000-0000-4000-8000-000000000001', 'owner', '', 'admin')`.execute(upgraded);
  await sql`
    insert into works (id, request_id, save_id, name, aspect_ratio, style_type, style_description)
      values ('00000000-0000-4000-8000-000000000002', gen_random_uuid(), gen_random_uuid(),
        '青果', '9:16', 'anime', '')`.execute(upgraded);
  await sql`
    insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
      shot_number, input, estimated_cents, cost_cents, cost_state, status, created_by)
    select gen_random_uuid(), '', '00000000-0000-4000-8000-000000000002', kind, 'm', 'm', true,
      1, '{}', 1, 1, 'reserved', 'queued', '00000000-0000-4000-8000-000000000001'
    from unnest(array['video', 'speech']) as kind`.execute(upgraded);
  await sql`
    insert into scripts (id, request_id, work_id, name, format, content, notes, created_by)
      values ('00000000-0000-4000-8000-000000000003', gen_random_uuid(),
        '00000000-0000-4000-8000-000000000002', '', 'paste', '第 1 集', '{}',
        '00000000-0000-4000-8000-000000000001')`.execute(upgraded);
  await sql`
    insert into script_episodes (id, work_id, script_id, position, title, paragraphs)
      values ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000003', 1, '第 1 集', '["雨夜"]')`.execute(upgraded);
  await sql`
    insert into jobs (request_id, request_item, work_id, kind, model, model_label, simulated,
      script_episode_id, input, estimated_cents, cost_cents, cost_state, status, created_by)
    values (gen_random_uuid(), '', '00000000-0000-4000-8000-000000000002', 'breakdown', 'm', 'm',
      true, '00000000-0000-4000-8000-000000000004', '{}', 1, 1, 'reserved', 'queued',
      '00000000-0000-4000-8000-000000000001')`.execute(upgraded);
  // 和真正执行时一样，放在一次事务里。
  await upgraded.transaction().execute((trx) => videoModels.up(trx as unknown as Kysely<unknown>));
  const jobs = await upgraded
    .selectFrom('jobs')
    .select(['kind', 'video_mode'])
    .orderBy('kind')
    .execute();
  expect(jobs).toEqual([
    { kind: 'breakdown', video_mode: null },
    { kind: 'speech', video_mode: null },
    { kind: 'video', video_mode: 'realtime' },
  ]);
  const change = (changes: object) =>
    upgraded
      .updateTable('jobs')
      .set(changes as never)
      .where('kind', '=', 'breakdown')
      .execute();
  await expect(change({ video_mode: 'batch' })).rejects.toThrow('不可修改');
  await expect(change({ script_episode_id: null })).rejects.toThrow('不可修改');
  await expect(change({ status: 'unknown' })).rejects.toThrow('jobs_breakdown_check');
  await expect(change({ provider_status: 'paused' })).resolves.toBeDefined();
  await upgraded.destroy();
});

test('裁过的镜头以前总带着“不放视频自己的声音”，改成照平常的来；主人打开过的留着，也照原来那么响', async () => {
  const { pool: own } = await createTestDatabase({ migrated: false });
  const old = createDatabase(own);
  try {
    // 只建这一条迁移要改的几张表。
    await sql`create table shots (id integer)`.execute(old);
    await sql`create table heard_voices (id integer)`.execute(old);
    await sql`create table final_cuts (id integer, settings jsonb)`.execute(old);
    await sql`insert into final_cuts values
      (1, '{"shots": [{"shotId": "一", "ownSound": false}, {"shotId": "二", "ownSound": true}]}'),
      (2, '{"shots": [{"shotId": "三", "ownSound": false}]}'),
      (3, '{"fadesIn": true}'), (4, '{"shots": []}')`.execute(old);
    await shotEnglish.up(old as unknown as Kysely<unknown>);
    const { rows } = await sql<{ settings: object }>`
      select settings from final_cuts order by id`.execute(old);
    expect(rows.map(({ settings }) => settings)).toEqual([
      {
        shots: [
          { shotId: '一', ownSound: null },
          { shotId: '二', ownSound: true },
        ],
        ownSoundVolume: 100,
      },
      { shots: [{ shotId: '三', ownSound: null }] },
      { fadesIn: true },
      { shots: [] },
    ]);
  } finally {
    await old.destroy();
  }
});

test('升级要改作品的内容时，归档的也照样改；升级完照样拦着', async () => {
  const { pool: other } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(other);
  await migrateToLatest(upgraded);
  // 当作还没有执行过 0034：它会改成片的设置。
  await other.query(`
    delete from kysely_migration where name = '0034_shot_english';
    alter table shots drop column english;
    alter table heard_voices drop column talk_ms, drop column is_silent;
    with work as (
      insert into works (request_id, name, aspect_ratio, style_type, style_description, save_id)
        values (uuidv7(), '旧作品', '9:16', 'anime', '', uuidv7()) returning id
    ), episode as (
      insert into episodes (request_id, work_id, position, title, save_id)
        select uuidv7(), id, 1, '', uuidv7() from work returning id, work_id
    ) insert into final_cuts (episode_id, work_id, settings, version, save_id)
        select id, work_id, '{"shots": [{"ownSound": false}]}', 2, uuidv7() from episode;
    update works set archived_at = now()`);
  expect(await migrateToLatest(upgraded)).toEqual(['0034_shot_english']);
  const { rows } = await other.query('select settings from final_cuts');
  expect(rows).toEqual([{ settings: { shots: [{ ownSound: null }] } }]);
  await expect(other.query('update final_cuts set version = 3')).rejects.toThrow('已归档');
  await upgraded.destroy();
});

test('只放开了自己机器、没有给钱的额度，升级时结束；给了钱的照旧，归档的也一样', async () => {
  const { pool: other } = await createTestDatabase({ migrated: false });
  const upgraded = createDatabase(other);
  await migrateToLatest(upgraded);
  // 当作还没有执行过 0042。
  await other.query(`
    delete from kysely_migration where name = '0042_own_machine';
    drop function require_approval_of_agent cascade;
    drop function is_on_own_machine;
    alter table jobs add constraint jobs_agent_needs_approval check (
      simulated or agent_activity_id is null or approval_id is not null);
    alter table agent_allowances drop constraint agent_allowances_has_money,
      add column includes_free boolean not null default true;
    insert into users (username, password_hash, role) values ('owner', '', 'admin');
    with work as (
      insert into works (request_id, name, aspect_ratio, style_type, style_description, save_id)
        select uuidv7(), name, '9:16', 'anime', '', uuidv7()
          from unnest(array['只有机器', '给了钱', '归档的']) as name returning id, name
    ) insert into agent_allowances (work_id, limit_cents, granted_by)
        select id, case when name = '给了钱' then 500 else 0 end, (select id from users) from work;
    update works set archived_at = now() where name = '归档的'`);
  expect(await migrateToLatest(upgraded)).toEqual(['0042_own_machine']);
  const { rows } = await other.query(`
    select name, ended_at is null as active from agent_allowances
      join works on works.id = work_id order by limit_cents desc, name`);
  expect(rows).toEqual([
    { name: '给了钱', active: true },
    { name: '只有机器', active: false },
    { name: '归档的', active: false },
  ]);
  await upgraded.destroy();
});
