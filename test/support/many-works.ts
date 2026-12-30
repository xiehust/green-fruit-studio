import type { Database } from '@green-fruit/db';
import {
  SIMULATED_SPEECH,
  type SpeechInput,
  snapshotHash,
  type VideoInput,
} from '@green-fruit/models';
import { type Kysely, sql } from 'kysely';
import { readSegments } from '../../apps/api/src/segments.ts';

/**
 * 直接往数据库里写很多部做到一半的作品，用来看首页快不快。每部三个角色、三个地点，都已定稿；
 * 每集四场，每个镜头两句台词，都有配音，还有 candidates 个视频候选，七成已经选用。媒体文件只有记录。
 */
export async function createManyWorks(
  db: Kysely<Database>,
  {
    works,
    episodes,
    shots,
    candidates = 2,
  }: { works: number; episodes: number; shots: number; candidates?: number },
): Promise<void> {
  const userId = (await db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  const scenes = 4;
  await sql`
    insert into works (request_id, save_id, name, aspect_ratio, style_type, style_description,
      budget_limit_cents, last_shot_number)
    select uuidv7(), uuidv7(), '作品 ' || n, case when n % 2 = 0 then '9:16' else '16:9' end,
      'anime', '二维赛璐璐，清晰线稿，青灰夜色配暖黄站灯', 30000, ${episodes * shots}
    from generate_series(1, ${sql.lit(works)}) as n`.execute(db);
  await sql`
    insert into characters (request_id, save_id, work_id, name, appearance, aliases, voice_id)
    select uuidv7(), uuidv7(), works.id, (array['阿栀', '陆沉', '老周'])[n],
      '十七岁，黑色长发及腰，左眼下有一颗痣，眼神倔强', array[(array['小栀', '阿沉', '周叔'])[n]],
      'simulated:young-woman-calm'
    from works, generate_series(1, 3) as n`.execute(db);
  await sql`
    insert into looks (request_id, save_id, work_id, character_id, name, description)
    select uuidv7(), uuidv7(), work_id, id, '校服', '白衬衫校服，袖口挽起，背旧帆布包'
    from characters`.execute(db);
  await sql`
    insert into locations (request_id, save_id, work_id, name, description)
    select uuidv7(), uuidv7(), works.id, '地点 ' || n, '废弃的旧站台，雨后积水，长椅生锈'
    from works, generate_series(1, 3) as n`.execute(db);
  await approveAll(db, userId);

  await sql`
    insert into episodes (request_id, save_id, work_id, position, title)
    select uuidv7(), uuidv7(), works.id, n, '第几夜' from works,
      generate_series(1, ${sql.lit(episodes)}) as n`.execute(db);
  await sql`
    insert into scenes (request_id, save_id, work_id, episode_id, position, time, location_id)
    select uuidv7(), uuidv7(), episodes.work_id, episodes.id, n, '雨夜，站灯昏黄',
      (select id from locations where work_id = episodes.work_id order by id offset n % 3 limit 1)
    from episodes, generate_series(1, ${sql.lit(scenes)}) as n`.execute(db);
  await sql`
    with planned as (
      select uuidv7() as segment_id, scenes.id as scene_id, scenes.work_id, n as position,
        row_number() over (partition by scenes.work_id order by scenes.id, n) as number
      from scenes, generate_series(1, ${sql.lit(shots / scenes)}) as n
    ), made as (
      insert into segments (id, save_id, work_id, scene_id, blocking)
      select segment_id, uuidv7(), work_id, scene_id, '阿栀在左侧朝右看，陆沉在右侧' from planned
    )
    insert into shots (request_id, save_id, work_id, scene_id, segment_id, number, position,
      duration_ms, size, camera_move, action)
    select uuidv7(), uuidv7(), work_id, scene_id, segment_id, number, position, 6000, 'medium_close',
      'push_in', '阿栀缓慢抬起伞沿，看着陆沉，雨水顺着伞骨往下滴' from planned`.execute(db);
  await sql`
    insert into shot_cast (shot_id, work_id, character_id, look_id, position)
    select shots.id, shots.work_id, looks.character_id, looks.id,
      row_number() over (partition by shots.id order by looks.id)
    from shots join looks on looks.work_id = shots.work_id
    join characters on characters.id = looks.character_id and characters.name <> '老周'
  `.execute(db);
  await sql`
    insert into lines (id, work_id, shot_id, character_id, position, text, tone, offscreen)
    select uuidv7(), work_id, shot_id, character_id, position,
      (array['这么晚，还有车吗？', '末班车，还有七分钟。'])[position], '克制', false
    from shot_cast`.execute(db);

  await addSpeech(db, userId);
  await addVideos(db, userId, candidates);
  // 数据是一下子写进去的，统计信息还没有更新。平常数据库自己会做。
  await sql`analyze`.execute(db);
}

async function approveAll(db: Kysely<Database>, userId: string) {
  await sql`
    with items as (
      select id as look_id, null::uuid as location_id, work_id, unnest(array['front', 'side', 'face'])
        as purpose from looks
      union all select null, id, work_id, 'wide' from locations
    ), files as (
      select *, uuidv7() as media_id from items
    ), made as (
      insert into media_files (id, request_id, work_id, content_type, byte_size, width, height)
      select media_id, uuidv7(), work_id, 'image/png', 1000, 720, 1080 from files
    )
    insert into reference_images (media_id, work_id, look_id, location_id, purpose)
    select media_id, work_id, look_id, location_id, purpose from files`.execute(db);
  await db.transaction().execute(async (trx) => {
    await sql`
      insert into approved_references (work_id, look_id, location_id, number, name, description,
        character_name, character_appearance, approved_by)
      select looks.work_id, looks.id, null::uuid, 1, looks.name, looks.description, characters.name,
        characters.appearance, ${userId}::uuid
      from looks join characters on characters.id = looks.character_id
      union all
      select work_id, null, id, 1, name, description, null, null, ${userId}::uuid from locations
    `.execute(trx);
    await sql`
      insert into approved_reference_images (approved_id, media_id, work_id, purpose)
      select approved.id, image.media_id, image.work_id, image.purpose from reference_images as image
      join approved_references as approved on approved.look_id = image.look_id
        or approved.location_id = image.location_id`.execute(trx);
  });
}

interface FakeJob {
  work_id: string;
  segment_id: string | null;
  shot_id: string;
  line_id: string | null;
  number: number;
  snapshot_hash: string | null;
  input: Omit<VideoInput, 'scenario'> | Omit<SpeechInput, 'scenario'>;
}

/** 写入已经完成的任务和结果。 */
async function insertJobs(
  db: Kysely<Database>,
  userId: string,
  kind: 'video' | 'speech',
  jobs: FakeJob[],
) {
  const [type, durationMs, cents, side, mode] =
    kind === 'video'
      ? (['video/mp4', 6000, 250, 768, 'realtime'] as const)
      : (['audio/wav', 1800, 1, null, null] as const);
  const model = kind === 'video' ? 'MiniMax-H3' : SIMULATED_SPEECH.model;
  for (let from = 0; from < jobs.length; from += 1000) {
    const batch = JSON.stringify(jobs.slice(from, from + 1000));
    await sql`
      with rows as (
        select *, uuidv7() as id, uuidv7() as media_id from jsonb_to_recordset(${batch}::jsonb)
          as row(work_id uuid, segment_id uuid, shot_id uuid, line_id uuid, number int,
            snapshot_hash text, input jsonb)
      ), made as (
        insert into jobs (id, request_id, request_item, work_id, kind, model, model_label, simulated,
          video_mode, segment_id, shot_id, line_id, shot_number, snapshot_hash, input, estimated_cents, cost_cents, cost_state,
          status, provider_job_id, created_by)
        select id, uuidv7(), '', work_id, ${kind}, ${model}, '测试', true, ${mode}::text, segment_id, shot_id, line_id,
          number, snapshot_hash, input || '{"scenario": "success"}', ${cents}::int, ${cents}::int, 'settled',
          'succeeded', id::text, ${userId}::uuid from rows
      ), files as (
        insert into media_files (id, request_id, work_id, content_type, byte_size, width, height,
          duration_ms)
        select media_id, uuidv7(), work_id, ${type}, 1000, ${side}::int, ${side}::int,
          ${durationMs}::int from rows
      )
      insert into job_files (work_id, job_id, role, position, media_id)
      select work_id, id, 'result', 1, media_id from rows`.execute(db);
  }
}

async function addSpeech(db: Kysely<Database>, userId: string) {
  const lines = await db
    .selectFrom('lines')
    .innerJoin('shots', 'shots.id', 'lines.shot_id')
    .select(['lines.id', 'lines.work_id', 'lines.shot_id', 'lines.text', 'lines.character_id'])
    .select('shots.number')
    .execute();
  await insertJobs(
    db,
    userId,
    'speech',
    lines.map(({ id, character_id, text, ...line }) => ({
      ...line,
      segment_id: null,
      line_id: id,
      snapshot_hash: null,
      input: { text, voiceId: 'simulated:young-woman-calm', characterId: character_id },
    })),
  );
}

async function addVideos(db: Kysely<Database>, userId: string, candidates: number) {
  const segments = await db.selectFrom('segments').select('id').execute();
  const contents = await readSegments(
    db,
    segments.map(({ id }) => id),
  );
  const jobs = [...contents].flatMap(([segment_id, { workId, shots, snapshot, videoModel }]) => {
    const [shot] = shots;
    if (!shot) return [];
    const { prompt, durationSeconds, materials } = videoModel.prepare(snapshot).request;
    const job: FakeJob = {
      work_id: workId,
      segment_id,
      shot_id: shot.id,
      line_id: null,
      number: shot.number,
      snapshot_hash: snapshotHash(snapshot),
      input: {
        snapshot,
        request: {
          prompt,
          durationSeconds,
          aspectRatio: snapshot.aspectRatio,
          imageIds: materials.flatMap((one) => (one.kind === 'image' ? one.mediaId : [])),
          audio: true,
        },
      },
    };
    return Array.from({ length: candidates }, () => job);
  });
  await insertJobs(db, userId, 'video', jobs);
  await sql`
    insert into selections (work_id, segment_id, job_id, selected_by)
    select distinct on (segment_id) work_id, segment_id, id, ${userId}::uuid from jobs
    where kind = 'video' and shot_number % 10 < 7 order by segment_id, id`.execute(db);
}
