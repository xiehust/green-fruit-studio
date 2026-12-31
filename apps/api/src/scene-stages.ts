import type { Database } from '@green-fruit/db';
import {
  completeStage,
  encodeTrack,
  reviewStage,
  spotsOf,
  stageTrack,
  VocabularyError,
} from '@green-fruit/previz';
import {
  BLOCKING_MAX_LENGTH,
  readBlocking,
  type SavedStage,
  type Stage,
  type StageContent,
  type StageShot,
  sceneLabel,
  type stageChangesSchema,
  writeBlocking,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { readReferences } from './references.ts';
import { lockSegments } from './regroup.ts';

const noScene = () => new ApiError(404, 'not_found', '没有这一场');

/** 存过没有。改回去之后，编号就是场自己的，见迁移 0038。 */
const isSaved = (row: { save_id: string | null }, sceneId: string) =>
  row.save_id !== null && row.save_id !== sceneId;

export const readStage = (db: Kysely<Database>, sceneId: string): Promise<Stage> =>
  readConsistently(db, (snapshot) => readStageIn(snapshot, sceneId));

/** 一场戏的舞台，连同这一场现在有哪些镜头和人。没有摆过的，是程序先排的。 */
export async function readStageIn(db: Kysely<Database>, sceneId: string): Promise<Stage> {
  const scene = await db
    .selectFrom('scenes')
    .innerJoin('works', 'works.id', 'scenes.work_id')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .leftJoin('stages', 'stages.scene_id', 'scenes.id')
    .select(['scenes.work_id', 'scenes.episode_id', 'scenes.time', 'works.aspect_ratio'])
    .select(['locations.name as place', 'stages.content', 'stages.version', 'stages.save_id'])
    .select(
      sql<number>`(select count(*)::int from scenes as earlier
        where earlier.episode_id = scenes.episode_id and earlier.position <= scenes.position)`.as(
        'order',
      ),
    )
    .where('scenes.id', '=', sceneId)
    .executeTakeFirst();
  if (!scene) throw noScene();
  const shots = await db
    .selectFrom('shots')
    .select(['id', 'segment_id', 'number', 'duration_ms', 'size', 'action'])
    .where('scene_id', '=', sceneId)
    .orderBy('position')
    .execute();
  const cast = await db
    .selectFrom('shot_cast')
    .innerJoin('characters', 'characters.id', 'shot_cast.character_id')
    .select(['shot_cast.shot_id', 'shot_cast.look_id', 'characters.id', 'characters.name'])
    .where('shot_cast.shot_id', '=', anyOf(shots.map(({ id }) => id)))
    .orderBy('shot_cast.position')
    .execute();
  const looks = await readReferences(db, 'look', {
    ids: [...new Set(cast.map(({ look_id }) => look_id))],
  });
  const infos = shots.map((shot) => ({
    ...{ shotId: shot.id, segmentId: shot.segment_id, number: shot.number },
    ...{ durationMs: shot.duration_ms, size: shot.size, action: shot.action },
    cast: cast.flatMap((member) => (member.shot_id === shot.id ? member.id : [])),
  }));
  const saved = isSaved(scene, sceneId) ? scene.content : null;
  // 只写了“想怎么站”、还没有摆的，人和机位都是空的，照样由程序先排。
  const isPlaced = saved !== null && saved.people.length > 0;
  const { people, shots: placed } = completeStage(isPlaced ? saved : null, {
    shots: infos,
    aspectRatio: scene.aspect_ratio,
  });
  return {
    sceneId,
    workId: scene.work_id,
    episodeId: scene.episode_id,
    label: sceneLabel(scene.order, scene.place, scene.time),
    aspectRatio: scene.aspect_ratio,
    version: scene.version ?? 1,
    saveId: scene.save_id ?? sceneId,
    arranged: isPlaced,
    note: saved?.note ?? '',
    people,
    shots: placed,
    characters: people.map(({ characterId }) => {
      const member = cast.find(({ id }) => id === characterId);
      const images = looks.find(({ id }) => id === member?.look_id)?.images ?? [];
      const image = images.find(({ purpose }) => purpose === 'face') ?? images[0];
      return { characterId, name: member?.name ?? '', imageId: image?.id ?? null };
    }),
    infos,
  };
}

type Changes = z.output<typeof stageChangesSchema>;

/**
 * 存一次。people 和 shots 按编号换掉，没有写到的不变。顺带把各段的“开场站位”写成舞台上的样子，照老办法拍的也用得上；主人自己
 * 写的、已经拍过的不动。版本不对时返回 409 和最新内容。
 */
export async function saveStage(
  db: Kysely<Database>,
  sceneId: string,
  { version, saveId, keepsBlocking, ...given }: Changes,
): Promise<SavedStage> {
  return db.transaction().execute(async (trx) => {
    await lockSegments(trx, sceneId);
    const before = await readStageIn(trx, sceneId);
    // 没收到回答又发了一次的，已经存好了。
    if (before.saveId === saveId && before.version === version + 1) {
      return { ...before, wrote: [], kept: [] };
    }
    if (before.version !== version) {
      throw new ApiError(409, 'version_conflict', '这一场的舞台刚被别人改过，你的修改还没有保存', {
        latest: before,
      });
    }
    checkChanges(before, given);
    const isPlaced = before.arranged || given.people !== undefined || given.shots !== undefined;
    const content: StageContent = {
      note: given.note ?? before.note,
      people: !isPlaced ? [] : merge(before.people, given.people, ({ characterId }) => characterId),
      shots: !isPlaced ? [] : merge(before.shots, given.shots, ({ shotId }) => shotId),
    };
    const stored = JSON.stringify(content);
    await trx
      .insertInto('stages')
      .values({
        ...{ scene_id: sceneId, work_id: before.workId, content: stored },
        ...{ version: version + 1, save_id: saveId },
      })
      .onConflict((conflict) =>
        conflict.column('scene_id').doUpdateSet({
          ...{ content: stored, version: version + 1, save_id: saveId },
          updated_at: sql<Date>`now()`,
        }),
      )
      .execute();
    const after = await readStageIn(trx, sceneId);
    const written =
      keepsBlocking || !isPlaced ? { wrote: [], kept: [] } : await writeSpots(trx, before, after);
    return { ...after, ...written };
  });
}

const merge = <T>(old: readonly T[], given: readonly T[] | undefined, key: (one: T) => string) =>
  old.map((one) => given?.find((next) => key(next) === key(one)) ?? one);

/** 写的人和镜头都要在这一场里，关节要写对。 */
function checkChanges(
  { people, shots, aspectRatio }: Stage,
  given: Pick<Changes, 'people' | 'shots'>,
): void {
  const wrong = (message: string) => new ApiError(400, 'invalid_input', message);
  const isHere = (characterId: string) => people.some((one) => one.characterId === characterId);
  const written = [
    ...(given.people ?? []).map(({ characterId }) => characterId),
    ...(given.shots ?? []).flatMap(({ camera, actors }) => [
      ...camera.aims,
      ...actors.map(({ characterId }) => characterId),
    ]),
  ];
  if (!written.every(isHere)) {
    throw wrong('舞台上只能有这一场出场的人。先把他加进一个镜头的出场，再来摆');
  }
  for (const shot of given.shots ?? []) {
    if (!shots.some(({ shotId }) => shotId === shot.shotId)) {
      throw wrong('有一个镜头不在这一场里，可能刚刚删掉了');
    }
    const actors = shot.actors.map(({ characterId }) => characterId);
    if (new Set(actors).size !== actors.length) throw wrong('一个镜头里同一个人写了两次');
    try {
      stageTrack(given.people ?? people, shot, aspectRatio);
    } catch (error) {
      if (error instanceof VocabularyError) throw wrong(error.message);
      throw error;
    }
  }
}

// ---- 开场站位 ----

/** 舞台上的样子写成“开场站位”，只看每一段的第一个镜头。写不下的不写。 */
function spotsBySegment(stage: Stage): Map<string, string> {
  const { seen } = reviewStage(stage, stage.aspectRatio);
  const nameOf = (id: string) =>
    stage.characters.find(({ characterId }) => characterId === id)?.name ?? '';
  const first = new Map<string, string>();
  for (const { segmentId, shotId } of stage.infos) {
    if (first.has(segmentId)) continue;
    const text = writeBlocking(spotsOf(seen.get(shotId) ?? [], nameOf));
    first.set(segmentId, text.length <= BLOCKING_MAX_LENGTH ? text : '');
  }
  return first;
}

async function writeSpots(
  trx: Transaction<Database>,
  before: Stage,
  after: Stage,
): Promise<Pick<SavedStage, 'wrote' | 'kept'>> {
  const old = before.arranged ? spotsBySegment(before) : new Map<string, string>();
  const next = spotsBySegment(after);
  const changed = [...next].filter(([id, text]) => text !== '' && text !== old.get(id));
  if (changed.length === 0) return { wrote: [], kept: [] };
  const ids = changed.map(([id]) => id);
  const rows = await trx
    .selectFrom('segments')
    .select(['id', 'blocking', 'save_id'])
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('jobs')
            .select('jobs.id')
            .whereRef('jobs.segment_id', '=', 'segments.id')
            .where('jobs.kind', '=', 'video')
            .where('jobs.status', 'not in', ['failed', 'cancelled']),
        )
        .as('filmed'),
    )
    .where('id', '=', anyOf(ids))
    .execute();
  const names = (
    await trx.selectFrom('characters').select('name').where('work_id', '=', after.workId).execute()
  ).map(({ name }) => name);
  const english = await trx
    .selectFrom('shots')
    .select('id')
    .where('id', '=', anyOf(after.infos.map(({ shotId }) => shotId)))
    .where(sql<boolean>`coalesce(english ->> 'text', '') <> ''`)
    .execute();
  const numbersOf = (segmentId: string) =>
    after.infos.flatMap((one) => (one.segmentId === segmentId ? one.number : []));
  const result: Pick<SavedStage, 'wrote' | 'kept'> = { wrote: [], kept: [] };
  for (const [segmentId, text] of changed) {
    const row = rows.find(({ id }) => id === segmentId);
    if (!row || row.blocking === text) continue;
    const shots = numbersOf(segmentId);
    const first = after.infos.find((one) => one.segmentId === segmentId)?.shotId;
    // 改了站位，拍好的会标过期，写好的英文也会对不上，所以都不动。
    const why = row.filmed
      ? 'filmed'
      : english.some(({ id }) => id === first)
        ? 'english'
        : row.blocking !== '' && !readBlocking(row.blocking, names)
          ? 'written'
          : null;
    if (why) {
      result.kept.push({ shots, why });
      continue;
    }
    const saveId = crypto.randomUUID();
    await trx
      .updateTable('segments')
      .set({ blocking: text, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', segmentId)
      .execute();
    result.wrote.push({
      ...{ segmentId, shots, before: row.blocking, after: text },
      ...{ saveId, beforeSaveId: row.save_id },
    });
  }
  return result;
}

/** 几个镜头的站位图，各是白模里的一帧。 */
export const stillsOf = (
  { people, aspectRatio }: Pick<Stage, 'people' | 'aspectRatio'>,
  shots: readonly StageShot[],
): Uint8Array[] => shots.map((shot) => encodeTrack(stageTrack(people, shot, aspectRatio)));
