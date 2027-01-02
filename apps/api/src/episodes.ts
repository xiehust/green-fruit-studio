import type { Database } from '@green-fruit/db';
import { readSpendingByShotAndSegment } from '@green-fruit/jobs';
import {
  completeEnglish,
  completeLineDelivery,
  type Episode,
  episodeLabel,
  groupBySection,
  type Line,
  type Scene,
  type Shot,
  type ShotLink,
  type SongSpan,
  type SpendingByMode,
  sceneLabel,
  sectionsOf,
  type WorkEpisodes,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { ApiError } from './errors.ts';
import { readFinalCut } from './final-cuts.ts';
import { readReferences } from './references.ts';
import { readSong, readSpans } from './song-cut.ts';

/** 一部作品的全部集，按顺序。 */
export async function readWorkEpisodes(
  db: Kysely<Database>,
  work: WorkEpisodes['work'],
): Promise<WorkEpisodes> {
  const episodes = await db
    .selectFrom('episodes')
    .leftJoin('scenes', 'scenes.episode_id', 'episodes.id')
    .leftJoin('shots', 'shots.scene_id', 'scenes.id')
    .select((eb) => [
      'episodes.id',
      'episodes.title',
      sql<number>`count(distinct scenes.id)::int`.as('scenes'),
      sql<number>`count(shots.id)::int`.as('shots'),
      eb.fn.coalesce(sql<number>`sum(shots.duration_ms)::float8`, eb.lit(0)).as('durationMs'),
    ])
    .where('episodes.work_id', '=', work.id)
    .groupBy('episodes.id')
    .orderBy('episodes.position')
    .execute();
  return { work, episodes };
}

export async function findEpisode(db: Kysely<Database>, id: string): Promise<Episode> {
  const row = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .selectAll('episodes')
    .select(['works.name as work_name', 'works.work_kind as kind'])
    .select(
      sql<number>`(
        select count(*)::int from episodes as earlier
        where earlier.work_id = episodes.work_id and earlier.position <= episodes.position
      )`.as('order'),
    )
    .where('episodes.id', '=', id)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一集');
  const isMv = row.kind === 'mv';
  const spans = isMv ? await readSpans(db, { episodeId: row.id }) : null;
  const scenes = await readScenes(db, row, spans);
  return {
    id: row.id,
    work: { id: row.work_id, name: row.work_name, kind: row.kind },
    order: row.order,
    title: row.title,
    version: row.version,
    saveId: row.save_id,
    scenes,
    ...(spans ? { sections: await readSections(db, row, scenes, spans) } : {}),
  };
}

/** MV 的每一场在歌的哪一段，写成一组的样子：同一段的共用第一场的编号。 */
export async function readSectionOf(
  db: Kysely<Database>,
  episodeId: string,
): Promise<Map<string, { sceneId: string; sceneLabel: string }>> {
  const { sections = [] } = await findEpisode(db, episodeId);
  return new Map(
    sections.flatMap(({ label: sceneLabel, sceneIds }) =>
      sceneIds.map((id) => [id, { sceneId: sceneIds[0] ?? id, sceneLabel }] as const),
    ),
  );
}

const lengthIn = (spans: ReadonlyMap<string, SongSpan> | null, shotId: string) => {
  const span = spans?.get(shotId);
  return span && span.endMs - span.startMs;
};

/** MV 的镜头在歌的哪一段。还没有选歌、没有对过歌词的合成一组。 */
async function readSections(
  db: Kysely<Database>,
  episode: { id: string; work_id: string },
  scenes: readonly Scene[],
  spans: ReadonlyMap<string, SongSpan>,
): Promise<NonNullable<Episode['sections']>> {
  if (scenes.length === 0) return [];
  const { music } = await readFinalCut(db, episode.id);
  const song = await readSong(db, episode.work_id, music);
  const sections = song?.timing ? sectionsOf(song.timing) : [];
  const groups = groupBySection(
    scenes.map(({ shots: [shot] }) => spans.get(shot?.id ?? '') ?? { startMs: 0, endMs: 0 }),
    sections,
  );
  return groups.map(({ label, indexes }) => ({
    label: label || '整首歌',
    sceneIds: indexes.flatMap((index) => scenes[index]?.id ?? []),
  }));
}

async function readScenes(
  db: Kysely<Database>,
  episode: { id: string; work_id: string },
  /** MV 的切点。列表里写的是成片里放多久，不是要拍多久。 */
  spans: ReadonlyMap<string, SongSpan> | null,
): Promise<Scene[]> {
  const rows = await db
    .selectFrom('scenes')
    .selectAll()
    .where('episode_id', '=', episode.id)
    .orderBy('position')
    .execute();
  if (rows.length === 0) return [];
  const locations = await readReferences(db, 'location', { workId: episode.work_id });
  const shots = await db
    .selectFrom('shots')
    .select(['id', 'scene_id', 'segment_id', 'number', 'duration_ms', 'size', 'action'])
    .select(
      sql<number>`(select count(*)::int from lines where lines.shot_id = shots.id)`.as(
        'line_count',
      ),
    )
    .select(
      sql<string[]>`array(
        select characters.name from shot_cast
        join characters on characters.id = shot_cast.character_id
        where shot_cast.shot_id = shots.id order by shot_cast.position
      )`.as('cast'),
    )
    .select(
      sql<string[]>`array(
        select shot_cast.look_id from shot_cast
        where shot_cast.shot_id = shots.id order by shot_cast.position
      )`.as('look_ids'),
    )
    .where(
      'scene_id',
      'in',
      rows.map((row) => row.id),
    )
    .orderBy('position')
    .execute();
  const { byShot, bySegment } = await readSpendingByShotAndSegment(
    db,
    shots.map((shot) => ({ id: shot.id, segmentId: shot.segment_id })),
  );
  return rows.map((row) => {
    const location = locations.find(({ id }) => id === row.location_id);
    if (!location) throw new Error('场引用的地点不存在');
    return {
      id: row.id,
      locationId: row.location_id,
      location: {
        name: location.name,
        status: location.status,
        disabledAt: location.disabledAt,
      },
      time: row.time,
      version: row.version,
      saveId: row.save_id,
      shots: shots
        .filter((shot) => shot.scene_id === row.id)
        .map((shot) => ({
          id: shot.id,
          number: shot.number,
          durationMs: lengthIn(spans, shot.id) ?? shot.duration_ms,
          size: shot.size,
          action: shot.action,
          segmentId: shot.segment_id,
          cast: shot.cast,
          lookIds: shot.look_ids,
          lineCount: shot.line_count,
          spending: byShot.get(shot.id) as SpendingByMode,
          segmentSpending: bySegment.get(shot.segment_id) as SpendingByMode,
        })),
    };
  });
}

export async function findScene(db: Kysely<Database>, id: string): Promise<Scene> {
  const row = await db
    .selectFrom('scenes')
    .select('episode_id')
    .where('id', '=', id)
    .executeTakeFirst();
  const episode = row && (await findEpisode(db, row.episode_id));
  const scene = episode?.scenes.find((one) => one.id === id);
  if (!scene) throw new ApiError(404, 'not_found', '没有这一场');
  return scene;
}

export async function findShot(db: Kysely<Database>, id: string): Promise<Shot> {
  const row = await db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .innerJoin('segments', 'segments.id', 'shots.segment_id')
    .selectAll('shots')
    .select([
      'scenes.episode_id',
      'segments.blocking',
      'segments.video_model',
      'segments.speaking',
      'segments.version as segment_version',
      'segments.save_id as segment_save_id',
    ])
    .where('shots.id', '=', id)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这个镜头');
  const episode = await findEpisode(db, row.episode_id);
  const index = episode.scenes.findIndex((scene) => scene.id === row.scene_id);
  const scene = episode.scenes[index];
  if (!scene) throw new ApiError(404, 'not_found', '没有这个镜头');
  const order = episode.scenes.flatMap((one) => one.shots);
  const section = episode.sections?.find(({ sceneIds }) => sceneIds.includes(scene.id))?.label;
  const at = order.findIndex((shot) => shot.id === id);
  const linkTo = (shot: ShotLink | undefined) =>
    shot ? { id: shot.id, number: shot.number } : null;
  const segments = [...Map.groupBy(scene.shots, (shot) => shot.segmentId)].map(([key, own]) => ({
    id: key,
    shots: own.map(({ id: shotId, number }) => ({ id: shotId, number })),
  }));
  const own = segments.findIndex((segment) => segment.id === row.segment_id);
  const cast = await db
    .selectFrom('shot_cast')
    .select(['character_id as characterId', 'look_id as lookId'])
    .where('shot_id', '=', id)
    .orderBy('position')
    .execute();
  return {
    id: row.id,
    number: row.number,
    work: episode.work,
    episode: {
      id: episode.id,
      label: episodeLabel(episode.order, episode.title, episode.work.kind),
    },
    scene: {
      id: scene.id,
      label: section
        ? `${section} · ${scene.location.name}`
        : sceneLabel(index + 1, scene.location.name, scene.time),
      time: scene.time,
    },
    previous: linkTo(order[at - 1]),
    next: linkTo(order[at + 1]),
    segment: {
      id: row.segment_id,
      blocking: row.blocking,
      videoModel: row.video_model,
      speaking: row.speaking,
      version: row.segment_version,
      saveId: row.segment_save_id,
      shots: segments[own]?.shots ?? [],
    },
    neighbors: { before: segments[own - 1] ?? null, after: segments[own + 1] ?? null },
    durationMs: row.duration_ms,
    size: row.size,
    cameraMove: row.camera_move,
    action: row.action,
    cameraPosition: row.camera_position,
    lens: row.lens,
    composition: row.composition,
    eyeline: row.eyeline,
    focus: row.focus,
    english: completeEnglish(row.english),
    cast,
    lines: await readLines(db, id),
    version: row.version,
    saveId: row.save_id,
  };
}

async function readLines(db: Kysely<Database>, shotId: string): Promise<Line[]> {
  const rows = await db
    .selectFrom('lines')
    .select(['id', 'character_id as characterId', 'text', 'tone', 'offscreen'])
    .select(['pause_ms as pauseMs', 'delivery'])
    .where('shot_id', '=', shotId)
    .orderBy('position')
    .execute();
  return rows.map((row) => ({ ...row, delivery: completeLineDelivery(row.delivery) }));
}
