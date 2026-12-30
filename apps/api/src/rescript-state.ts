import type { Database } from '@green-fruit/db';
import { segmentLimitsOf } from '@green-fruit/models';
import {
  completeLineDelivery,
  type EpisodeText,
  type RescriptEpisode,
  type RescriptInput,
  type RescriptShot,
  sceneLabel,
} from '@green-fruit/shared';
import type { Kysely, Transaction } from 'kysely';
import { anyOf } from './any-of.ts';
import { ApiError } from './errors.ts';
import { lockSegments } from './regroup.ts';
import { readKnown } from './scripts.ts';
import { readVideoDefaults } from './video-models.ts';

export interface ScriptText extends EpisodeText {
  id: string;
  name: string;
  order: number;
  importedAt: Date;
}
/** 换剧本要用到的全部内容。查询次数不随镜头数增加。 */
export interface RescriptState {
  workId: string;
  episodeId: string;
  old: ScriptText;
  next: ScriptText;
  input: RescriptInput;
  /** 每一场的名称，新旧对照时用。 */
  sceneLabels: Map<string, string>;
}

const noScript = () => new ApiError(404, 'not_found', '没有这一集剧本');

/**
 * 一集现在的内容，和新旧两份剧本。新剧本必须是同一部作品的。要在一个事务里调用，几次查询才对得上。
 */
export async function readRescriptState(
  db: Kysely<Database>,
  episodeId: string,
  scriptEpisodeId: string,
): Promise<RescriptState> {
  const episode = await db
    .selectFrom('episodes')
    .select(['id', 'work_id', 'title', 'version', 'script_episode_id'])
    .where('id', '=', episodeId)
    .executeTakeFirst();
  if (!episode) throw new ApiError(404, 'not_found', '没有这一集');
  if (!episode.script_episode_id) {
    throw new ApiError(409, 'not_ready', '这一集不是从剧本来的，没有可以对照的旧剧本');
  }
  const workId = episode.work_id;
  const texts = await db
    .selectFrom('script_episodes as episode')
    .innerJoin('scripts', 'scripts.id', 'episode.script_id')
    .select(['episode.id', 'episode.title', 'episode.paragraphs', 'episode.position as order'])
    .select(['scripts.name', 'scripts.created_at as importedAt'])
    .where('episode.work_id', '=', workId)
    .where('episode.id', '=', anyOf([episode.script_episode_id, scriptEpisodeId]))
    .execute();
  const old = texts.find((one) => one.id === episode.script_episode_id);
  const next = texts.find((one) => one.id === scriptEpisodeId);
  if (!old || !next) throw noScript();

  const { scenes, labels } = await readEpisodeScenes(db, episodeId);
  const known = await readKnown(db, workId);
  const { videoModel } = await readVideoDefaults(db, workId);
  return {
    workId,
    episodeId,
    old,
    next,
    sceneLabels: labels,
    input: {
      old: { title: old.title, paragraphs: old.paragraphs },
      next: { title: next.title, paragraphs: next.paragraphs },
      episode: { title: episode.title, version: episode.version, scenes },
      known,
      written: await readWritten(db, episodeId, known),
      omitted: await readOmitted(db, episodeId),
      limits: segmentLimitsOf(videoModel),
    },
  };
}

async function readEpisodeScenes(
  db: Kysely<Database>,
  episodeId: string,
): Promise<{ scenes: RescriptEpisode['scenes']; labels: Map<string, string> }> {
  const scenes = await db
    .selectFrom('scenes')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .select(['scenes.id', 'scenes.location_id', 'scenes.time', 'scenes.version'])
    .select('locations.name as location')
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .execute();
  const shots = await db
    .selectFrom('shots')
    .leftJoin('shot_sources as source', 'source.shot_id', 'shots.id')
    .select(['shots.id', 'shots.scene_id', 'segment_id', 'number', 'version', 'duration_ms'])
    .select(['size', 'camera_move', 'shots.action', 'camera_position', 'lens', 'composition'])
    .select(['eyeline', 'focus', 'source.paragraphs', 'source.lines as places'])
    .select(['source.action as source_action', 'source.former'])
    .where('shots.scene_id', '=', anyOf(scenes.map((scene) => scene.id)))
    .orderBy('shots.position')
    .execute();
  const ids = shots.map((shot) => shot.id);
  const cast = await db
    .selectFrom('shot_cast')
    .select(['shot_id', 'character_id as characterId', 'look_id as lookId'])
    .where('shot_id', '=', anyOf(ids))
    .orderBy('position')
    .execute();
  const lines = await db
    .selectFrom('lines')
    .select(['shot_id', 'id', 'character_id as characterId', 'text', 'tone', 'offscreen'])
    .select(['pause_ms as pauseMs', 'delivery'])
    .where('shot_id', '=', anyOf(ids))
    .orderBy('position')
    .execute();
  const castOf = Map.groupBy(cast, (one) => one.shot_id);
  const linesOf = Map.groupBy(lines, (one) => one.shot_id);
  const shotsOf = Map.groupBy(shots, (one) => one.scene_id);
  const toShot = (row: (typeof shots)[number]): RescriptShot => ({
    id: row.id,
    number: row.number,
    segmentId: row.segment_id,
    version: row.version,
    durationMs: row.duration_ms,
    size: row.size,
    cameraMove: row.camera_move,
    action: row.action,
    cameraPosition: row.camera_position,
    lens: row.lens,
    composition: row.composition,
    eyeline: row.eyeline,
    focus: row.focus,
    cast: (castOf.get(row.id) ?? []).map(({ shot_id, ...one }) => one),
    lines: (linesOf.get(row.id) ?? []).map(({ shot_id, ...one }) => ({
      ...one,
      delivery: completeLineDelivery(one.delivery),
    })),
    source: row.paragraphs && {
      paragraphs: row.paragraphs,
      lines: row.places ?? [],
      action: row.source_action,
      former: row.former ?? [],
    },
  });
  return {
    scenes: scenes.map((scene) => ({
      id: scene.id,
      locationId: scene.location_id,
      location: scene.location,
      time: scene.time,
      version: scene.version,
      shots: (shotsOf.get(scene.id) ?? []).map(toShot),
    })),
    labels: new Map(
      scenes.map(({ id, location, time }, index) => [id, sceneLabel(index + 1, location, time)]),
    ),
  };
}

/** 拆分稿里改过称呼的角色，原文里可能还写着旧的。 */
async function readWritten(
  db: Kysely<Database>,
  episodeId: string,
  known: RescriptInput['known'],
): Promise<RescriptInput['written']> {
  const drafts = await db
    .selectFrom('breakdowns')
    .innerJoin('breakdown_versions as latest', (join) =>
      join
        .onRef('latest.breakdown_id', '=', 'breakdowns.id')
        .onRef('latest.version', '=', 'breakdowns.version'),
    )
    .select('latest.content')
    .where('breakdowns.episode_id', '=', episodeId)
    .execute();
  return drafts.flatMap(({ content }) =>
    content.characters.flatMap(({ name, aliases, written }) => {
      const names = [name, ...aliases.map((alias) => alias.name)];
      const owner = known.characters.find((one) =>
        [one.name, ...one.aliases].some((other) => names.includes(other)),
      );
      return owner ? written.map((one) => ({ name: one, characterId: owner.id })) : [];
    }),
  );
}

/** 最近一次换剧本时，没有做成镜头的段落。撤销过的不算。 */
async function readOmitted(db: Kysely<Database>, episodeId: string): Promise<string[]> {
  const row = await db
    .selectFrom('rescripts')
    .select('omitted')
    .where('episode_id', '=', episodeId)
    .where('undone_at', 'is', null)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.omitted ?? [];
}

/**
 * 锁住这一集和里面的场、段、镜头，同时的修改要等着，之后会发现版本变了。先后和 lockSegments 一样：作品、
 * 场、段，最后才是镜头，这样和提交生成、合成一段同时发生时，不会互相等，也不会两边都成。
 */
export async function lockEpisode(trx: Transaction<Database>, episodeId: string) {
  await trx
    .selectFrom('works')
    .select('id')
    .where('id', '=', (eb) =>
      eb.selectFrom('episodes').select('work_id').where('id', '=', episodeId),
    )
    .forNoKeyUpdate()
    .execute();
  const episode = await trx
    .selectFrom('episodes')
    .select('id')
    .where('id', '=', episodeId)
    .forUpdate()
    .executeTakeFirst();
  if (!episode) throw new ApiError(404, 'not_found', '没有这一集');
  const scenes = await trx
    .selectFrom('scenes')
    .select('id')
    .where('episode_id', '=', episodeId)
    .orderBy('id')
    .execute();
  for (const { id } of scenes) await lockSegments(trx, id);
  await trx
    .selectFrom('shots')
    .select('id')
    .where('scene_id', '=', anyOf(scenes.map((scene) => scene.id)))
    .orderBy('id')
    .forUpdate()
    .execute();
}
