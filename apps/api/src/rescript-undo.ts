import type { Database } from '@green-fruit/db';
import { findVideoModel } from '@green-fruit/models';
import { type Kysely, sql, type Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { fingerprintOf } from './freshness.ts';
import { countPictures } from './old-pictures.ts';
import { describeTurnsReal, findBusy, type Obstacle } from './regroup.ts';

type Row = Record<string, unknown> & { id: string };
type ShotRow = Record<string, unknown> & { shot_id: string };
/** 一集里的全部行，原样留着。updated_at 不在里面，因为它不算内容。 */
export interface EpisodeRows {
  episode: { title: string; script_episode_id: string | null };
  scenes: Row[];
  segments: Row[];
  shots: Row[];
  cast: ShotRow[];
  lines: (ShotRow & { id: string })[];
  sources: ShotRow[];
}
/** 换剧本之前的样子。links 和 selections 只记删掉了的那些镜头、段和台词的，别的不会断开。 */
export interface BeforeRescript extends EpisodeRows {
  links: {
    id: string;
    segment_id: string | null;
    shot_id: string | null;
    line_id: string | null;
  }[];
  selections: {
    segment_id: string | null;
    line_id: string | null;
    job_id: string;
    selected_by: string;
  }[];
  /** 删掉的段上的白模。有白模之前存下的没有这一项。 */
  previzes?: { id: string; segment_id: string }[];
  /** 各场的舞台。场删掉时跟着没有，撤销时放回来。有舞台之前存下的没有这一项。 */
  stages?: Record<string, unknown>[];
  /** 空景和开场图是给哪一场、哪个镜头出的，选过哪几张。有它们之前存下的没有这一项。 */
  pictures?: {
    links: { id: string; scene_id: string | null; opening_shot_id: string | null }[];
    choices: Record<string, unknown>[];
  };
}

export async function readRows(db: Kysely<Database>, episodeId: string): Promise<EpisodeRows> {
  const scenes = sql`(select id from scenes where episode_id = ${episodeId})`;
  const shots = sql`(select id from shots where scene_id in ${scenes})`;
  const all = (table: string, where: ReturnType<typeof sql>, order: string) => sql`(
    select coalesce(jsonb_agg(to_jsonb(item) - 'updated_at' order by ${sql.raw(order)}), '[]')
    from ${sql.table(table)} as item where ${where})`;
  const { rows } = await sql<{ rows: EpisodeRows }>`
    select jsonb_build_object(
      'episode', jsonb_build_object('title', title, 'script_episode_id', script_episode_id),
      'scenes', ${all('scenes', sql`episode_id = ${episodeId}`, 'id')},
      'segments', ${all('segments', sql`scene_id in ${scenes}`, 'id')},
      'shots', ${all('shots', sql`scene_id in ${scenes}`, 'id')},
      'cast', ${all('shot_cast', sql`shot_id in ${shots}`, 'shot_id, position')},
      'lines', ${all('lines', sql`shot_id in ${shots}`, 'id')},
      'sources', ${all('shot_sources', sql`shot_id in ${shots}`, 'shot_id')}
    ) as rows from episodes where id = ${episodeId}`.execute(db);
  const [found] = rows;
  if (!found) throw new Error('这一集已经不在了');
  return found.rows;
}

export const hashOf = (rows: EpisodeRows) => fingerprintOf(rows);

/** 撤销之后，哪些镜头换回以前的模型，从不花钱变成真的花钱。换剧本时删掉的、撤销才回来的不算，现在没有在用。 */
export async function findUndoTurnsReal(
  db: Kysely<Database>,
  episodeId: string,
  id: string,
): Promise<string[]> {
  const { before: all, work_model } = await db
    .selectFrom('rescripts')
    .innerJoin('episodes', 'episodes.id', 'rescripts.episode_id')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select(['rescripts.before', 'works.video_model as work_model'])
    .where('rescripts.id', '=', id)
    .executeTakeFirstOrThrow();
  const before = all as BeforeRescript;
  const now = await readRows(db, episodeId);
  const modelsOf = ({ shots, segments }: EpisodeRows) => {
    const own = new Map(segments.map((row) => [row.id, row.video_model as string | null]));
    return new Map(
      shots.map((shot) => [
        shot.id,
        findVideoModel(own.get(String(shot.segment_id)) ?? work_model),
      ]),
    );
  };
  const current = modelsOf(now);
  const numberOf = new Map(before.shots.map((shot) => [shot.id, Number(shot.number)]));
  const changed = [...modelsOf(before)].flatMap(([shotId, back]) => {
    const old = current.get(shotId);
    return back && old && back !== old ? [{ ids: [shotId], old, back }] : [];
  });
  const label = (ids: readonly string[]) =>
    `镜头 ${ids.map((one) => numberOf.get(one)).join('、')} `;
  return [...Map.groupBy(changed, ({ back }) => back)].flatMap(([back, groups]) =>
    describeTurnsReal(groups, back, label, '撤销之后'),
  );
}

/**
 * 为什么不能撤销，能撤销时为 null。撤销会删掉换剧本时新加的镜头、段和台词，花过钱的结果就再也选不回来，
 * 所以它们生成过任何东西之后，就不能撤销。还没有交出去、停着的，先处理好就能撤销，写明去哪里。
 */
export async function whyNotUndo(
  db: Kysely<Database>,
  episodeId: string,
  id: string,
): Promise<Obstacle | null> {
  const { before: all, after_hash } = await db
    .selectFrom('rescripts')
    .select(['before', 'after_hash'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const before = all as BeforeRescript;
  const now = await readRows(db, episodeId);
  if (hashOf(now) !== after_hash && hashOf(withoutNewColumns(before, now)) !== after_hash) {
    return { text: '之后又改过这一集，撤销会丢掉那些修改', place: null };
  }
  const added = (table: 'scenes' | 'shots' | 'segments' | 'lines') => {
    const old = new Set(before[table].map((row) => row.id));
    return now[table].flatMap((row) => (old.has(row.id) ? [] : row.id));
  };
  const made = await db
    .selectFrom('jobs')
    .leftJoin('lines', 'lines.id', 'jobs.line_id')
    .innerJoin('shots', (join) =>
      join.on((eb) =>
        eb.or([
          eb('shots.id', '=', eb.ref('jobs.shot_id')),
          eb('shots.id', '=', eb.ref('lines.shot_id')),
          eb('shots.segment_id', '=', eb.ref('jobs.segment_id')),
        ]),
      ),
    )
    .select(['shots.number', 'jobs.segment_id', 'jobs.kind', 'jobs.status'])
    .select('jobs.provider_status')
    // 没有结果、也没有花钱的，不用留着。自己上传的录音不花钱，但是有结果。
    .where((eb) =>
      eb.or([
        eb('jobs.status', 'not in', ['failed', 'cancelled']),
        eb('jobs.cost_state', '<>', 'released'),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('jobs.segment_id', '=', anyOf(added('segments'))),
        eb('jobs.shot_id', '=', anyOf(added('shots'))),
        eb('jobs.line_id', '=', anyOf(added('lines'))),
      ]),
    )
    .orderBy('shots.number')
    .execute();
  if (made.length === 0) {
    const previz = await db
      .selectFrom('previzes')
      .innerJoin('shots', 'shots.segment_id', 'previzes.segment_id')
      .select('shots.number')
      .where('previzes.segment_id', '=', anyOf(added('segments')))
      .orderBy('shots.number')
      .limit(1)
      .executeTakeFirst();
    if (previz) {
      const text = `换剧本时新加或分出来的内容，在镜头 ${previz.number} 上已经做了白模，撤销之后就没有了`;
      return { text, place: null };
    }
    const staged = await db
      .selectFrom('stages')
      .select('scene_id')
      .where('scene_id', '=', anyOf(added('scenes')))
      .where(sql<boolean>`save_id <> scene_id`)
      .limit(1)
      .executeTakeFirst();
    if (staged) {
      return { text: '换剧本时新加的一场已经摆了舞台，撤销之后就没有了', place: null };
    }
    if (await countPictures(db, { sceneIds: added('scenes'), shotIds: added('shots') })) {
      const text = '换剧本时新加的场或镜头已经出过空景、开场图，撤销之后就选不回来了';
      return { text, place: null };
    }
    // 换剧本时接着用了以前的一段，撤销会让它又不再用。
    const membersOf = ({ shots }: EpisodeRows, id: string) =>
      shots.flatMap((shot) => (shot.segment_id === id ? shot.id : [])).join();
    const changed = now.segments.flatMap(({ id }) =>
      membersOf(now, id) !== '' && membersOf(now, id) !== membersOf(before, id)
        ? {
            id,
            label: `镜头 ${now.shots.flatMap((shot) => (shot.segment_id === id ? Number(shot.number) : [])).join('、')} `,
          }
        : [],
    );
    const [busy] = await findBusy(db, changed, '改');
    return busy ?? null;
  }
  const which = [...new Set(made.map(({ number }) => number))].join('、');
  const isHeld = made.every(
    (job) => job.kind === 'video' && job.status === 'queued' && job.provider_status === 'paused',
  );
  if (isHeld) {
    const held = [...new Set(made.flatMap((job) => job.segment_id ?? []))];
    const labeled = held.map((segmentId) => ({ id: segmentId, label: `镜头 ${which} ` }));
    const [busy] = await findBusy(db, labeled, '撤销');
    if (busy) return busy;
  }
  const text = `换剧本时新加或分出来的内容，在镜头 ${which} 里已经生成过视频或配音，撤销之后就选不回来了`;
  return { text, place: null };
}

/**
 * 这一集里还撤销得了的那几次换剧本，照着存下的内容还能恢复。之后又改过这一集的就撤销不了，以后也不会再行。别的原因拦着的
 * 可能只是暂时的，也算在里面。
 */
export async function findUndoable(
  db: Kysely<Database>,
  episodeId: string,
): Promise<BeforeRescript[]> {
  const rows = await db
    .selectFrom('rescripts')
    .select(['before', 'after_hash'])
    .where('episode_id', '=', episodeId)
    .where('undone_at', 'is', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const now = await readRows(db, episodeId);
  const found: BeforeRescript[] = [];
  // 后面的撤销之后，正好回到前一次刚换好时的样子，前一次才能接着撤销。
  let state: EpisodeRows = now;
  for (const { before: all, after_hash } of rows) {
    const before = all as BeforeRescript;
    if (hashOf(state) !== after_hash && hashOf(withoutNewColumns(before, state)) !== after_hash) {
      break;
    }
    found.push(before);
    const {
      links: _,
      selections: __,
      previzes: ___,
      stages: ____,
      pictures: _____,
      ...restored
    } = before;
    state = restored;
  }
  return found;
}

/** 能换剧本之后才加的列。换之前表里一行都没有时，看不出当时有哪些列，靠它知道。以后再加列也写进来。 */
const ADDED_LATER = [
  'pause_ms',
  'delivery',
  'english',
  'speaking',
  'from_opening',
  'opening_plate',
];
const TABLES = ['scenes', 'segments', 'shots', 'cast', 'lines', 'sources'] as const;

/**
 * studio 更新之后表里可能多了列。去掉换剧本时还没有的，和当时一样了再比。主人改过新的那一列时，镜头的版本也变了，照样
 * 对不上。
 */
function withoutNewColumns(before: EpisodeRows, now: EpisodeRows): EpisodeRows {
  const trimmed = TABLES.map((table) => {
    const [old] = before[table];
    const isOld = (column: string) => (old ? column in old : !ADDED_LATER.includes(column));
    const trim = (row: object) =>
      Object.fromEntries(Object.entries(row).filter(([column]) => isOld(column)));
    return [table, now[table].map(trim)];
  });
  return { ...now, ...Object.fromEntries(trimmed) };
}

/** 这几个镜头、段和台词的生成任务和选用。删掉之后数据库会断开，撤销时照着接回去。 */
export async function readLinks(
  db: Kysely<Database>,
  { shotIds, segmentIds, lineIds }: { shotIds: string[]; segmentIds: string[]; lineIds: string[] },
): Promise<Required<Pick<BeforeRescript, 'links' | 'selections' | 'previzes'>>> {
  const links = await db
    .selectFrom('jobs')
    .select(['id', 'segment_id', 'shot_id', 'line_id'])
    .where((eb) =>
      eb.or([
        eb('segment_id', '=', anyOf(segmentIds)),
        eb('shot_id', '=', anyOf(shotIds)),
        eb('line_id', '=', anyOf(lineIds)),
      ]),
    )
    .execute();
  const selections = await sql<BeforeRescript['selections'][number]>`
    select segment_id, line_id, job_id, selected_by from (
      select distinct on (segment_id, line_id) * from selections
      where segment_id = ${anyOf(segmentIds)} or line_id = ${anyOf(lineIds)}
      order by segment_id, line_id, created_at desc, id desc
    ) as latest where job_id is not null`.execute(db);
  const previzes = await sql<{ id: string; segment_id: string }>`
    select id, segment_id from previzes where segment_id = ${anyOf(segmentIds)}`.execute(db);
  return { links, selections: selections.rows, previzes: previzes.rows };
}

/** 这一集各场的舞台。 */
export async function readStageRows(
  db: Kysely<Database>,
  episodeId: string,
): Promise<Record<string, unknown>[]> {
  const { rows } = await sql<{ row: Record<string, unknown> }>`
    select to_jsonb(stages) as row from stages
      where scene_id in (select id from scenes where episode_id = ${episodeId})`.execute(db);
  return rows.map(({ row }) => row);
}

/** 这一集的空景和开场图，场和镜头删掉时会断开。 */
export async function readPictureRows(
  db: Kysely<Database>,
  episodeId: string,
): Promise<NonNullable<BeforeRescript['pictures']>> {
  const scenes = sql`select id from scenes where episode_id = ${episodeId}`;
  const shots = sql`select id from shots where scene_id in (${scenes})`;
  const links = await sql<NonNullable<BeforeRescript['pictures']>['links'][number]>`
    select id, scene_id, opening_shot_id from jobs
      where scene_id in (${scenes}) or opening_shot_id in (${shots})`.execute(db);
  const choices = await sql<{ row: Record<string, unknown> }>`
    select to_jsonb(picture_choices) as row from picture_choices
      where scene_id in (${scenes}) or shot_id in (${shots})
      order by created_at, id`.execute(db);
  return { links: links.rows, choices: choices.rows.map(({ row }) => row) };
}

/** 换剧本会改的列，撤销时改回去。别的列没有变。 */
const COLUMNS = {
  scenes: ['location_id', 'time', 'position'],
  segments: [
    'scene_id',
    'blocking',
    'video_model',
    'speaking',
    'model_from_merge',
    'retired_shots',
  ],
  shots: ['action', 'scene_id', 'segment_id', 'position'],
} as const;

/**
 * 把这一集恢复成换剧本之前的样子，包括删掉的镜头、它的候选和选用。调用的人先锁好，并核对过之后没有再改。
 * 换剧本时新加的镜头和场会删掉；新建的角色和地点留着。
 */
export async function restoreRows(
  trx: Transaction<Database>,
  episodeId: string,
  before: BeforeRescript,
) {
  const saveId = crypto.randomUUID();
  await sql`set constraints shots_work_id_scene_id_segment_id_fkey deferred`.execute(trx);
  const { title, script_episode_id } = before.episode;
  await trx
    .updateTable('episodes')
    .set({ title, script_episode_id })
    .set((eb) => ({
      version: sql<number>`version + (title is distinct from ${title})::int`,
      save_id: sql<string>`case when title is distinct from ${title}
        then ${saveId}::uuid else ${eb.ref('save_id')} end`,
    }))
    .where('id', '=', episodeId)
    .execute();

  for (const table of ['scenes', 'segments', 'shots'] as const) {
    await restoreTable(trx, table, before[table], saveId);
  }
  const shotIds = before.shots.map((shot) => shot.id);
  const lineIds = before.lines.map((line) => line.id);
  await sql`
    delete from lines where shot_id = ${anyOf(shotIds)} and id <> all(${lineIds}::uuid[])
  `.execute(trx);
  const lineColumns = [
    'character_id',
    'position',
    'text',
    'tone',
    'offscreen',
    'pause_ms',
    'delivery',
  ];
  await sql`
    ${insertRows('lines', before.lines)}
    on conflict (id) do update set ${assign(lineColumns, before.lines)}`.execute(trx);
  for (const [table, rows] of [
    ['shot_cast', before.cast],
    ['shot_sources', before.sources],
  ] as const) {
    await trx.deleteFrom(table).where('shot_id', '=', anyOf(shotIds)).execute();
    await insertRows(table, rows).execute(trx);
  }

  // 换剧本时新加的。先删镜头，再删段和场。
  const sceneIds = before.scenes.map((scene) => scene.id);
  const segmentIds = before.segments.map((segment) => segment.id);
  const inside = sql`scene_id in (select id from scenes where episode_id = ${episodeId})`;
  await sql`delete from shots where ${inside} and id <> all(${shotIds}::uuid[])`.execute(trx);
  await sql`delete from segments where ${inside} and id <> all(${segmentIds}::uuid[])`.execute(trx);
  await sql`
    delete from scenes where episode_id = ${episodeId} and id <> all(${sceneIds}::uuid[])
  `.execute(trx);
  await sql`set constraints shots_work_id_scene_id_segment_id_fkey immediate`.execute(trx);

  await sql`
    update jobs set segment_id = old.segment_id, shot_id = old.shot_id, line_id = old.line_id
    from jsonb_to_recordset(${toJson(before.links)})
      as old (id uuid, segment_id uuid, shot_id uuid, line_id uuid)
    where jobs.id = old.id`.execute(trx);
  await sql`
    update previzes set segment_id = old.segment_id
    from jsonb_to_recordset(${toJson(before.previzes ?? [])}) as old (id uuid, segment_id uuid)
    where previzes.id = old.id`.execute(trx);
  if (before.stages && before.stages.length > 0) {
    // 场还在的，舞台也还在，之后可能又摆过，不动。
    await sql`${insertRows('stages', before.stages)} on conflict do nothing`.execute(trx);
  }
  if (before.pictures) {
    const { links, choices } = before.pictures;
    await sql`
      update jobs set scene_id = old.scene_id, opening_shot_id = old.opening_shot_id
      from jsonb_to_recordset(${toJson(links)})
        as old (id uuid, scene_id uuid, opening_shot_id uuid)
      where jobs.id = old.id`.execute(trx);
    if (choices.length > 0) {
      await sql`${insertRows('picture_choices', choices)} on conflict do nothing`.execute(trx);
    }
  }
  if (before.selections.length > 0) {
    await trx
      .insertInto('selections')
      .values(
        before.selections.map((one) => ({
          ...one,
          work_id: sql<string>`(select work_id from episodes where id = ${episodeId})`,
        })),
      )
      .execute();
  }
}

const toJson = (rows: readonly object[]) => sql`${JSON.stringify(rows)}::jsonb`;
/** 只写存下来时就有的列。后来加的，重新加回来的行用默认的，还在的行不动。 */
export function insertRows(table: string, rows: readonly object[]) {
  const columns = sql.join(Object.keys(rows[0] ?? { id: '' }).map((column) => sql.ref(column)));
  return sql`
    insert into ${sql.table(table)} (${columns})
    select ${columns} from jsonb_populate_recordset(null::${sql.table(table)}, ${toJson(rows)})`;
}
const assign = (columns: readonly string[], [first]: readonly object[]) =>
  sql.join(
    columns
      .filter((column) => !first || column in first)
      .map((column) => sql`${sql.ref(column)} = excluded.${sql.ref(column)}`),
  );

async function restoreTable(
  trx: Transaction<Database>,
  table: keyof typeof COLUMNS,
  rows: readonly Row[],
  saveId: string,
) {
  if (rows.length === 0) return;
  const complete = rows.map((row) => ({ ...row, updated_at: new Date().toISOString() }));
  const now = sql.table(table);
  // version 不同，就是换剧本时改过内容，改回去也算一次修改。
  const isChanged = sql`(${now}.version <> excluded.version)`;
  await sql`
    ${insertRows(table, complete)}
    on conflict (id) do update set
      ${assign(COLUMNS[table], complete)},
      version = ${now}.version + ${isChanged}::int,
      save_id = case when ${isChanged} then ${saveId}::uuid else ${now}.save_id end`.execute(trx);
}
