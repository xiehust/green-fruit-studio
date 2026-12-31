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
  type SavedStage,
  type Stage,
  type StageContent,
  type StagePerson,
  type StageShot,
  type StoredStage,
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
const NOTHING: StoredStage = { note: '', people: [], shots: [], blockings: {} };

export const readStage = (db: Kysely<Database>, sceneId: string): Promise<Stage> =>
  readConsistently(db, (snapshot) => readStageIn(snapshot, sceneId));

/** 一场戏的舞台，连同这一场现在有哪些镜头和人。没有摆过的，是程序先排的。 */
export async function readStageIn(db: Kysely<Database>, sceneId: string): Promise<Stage> {
  return (await readWhole(db, sceneId)).stage;
}

/** 连同存着的那一份，和各段的开场站位照舞台该怎样写。 */
async function readWhole(db: Kysely<Database>, sceneId: string) {
  const scene = await db
    .selectFrom('scenes')
    .innerJoin('works', 'works.id', 'scenes.work_id')
    .innerJoin('locations', 'locations.id', 'scenes.location_id')
    .leftJoin('stages', 'stages.scene_id', 'scenes.id')
    .select(['scenes.work_id', 'scenes.episode_id', 'scenes.time', 'works.aspect_ratio'])
    .select(['locations.name as place', 'stages.content', 'stages.blockings'])
    .select(['stages.version', 'stages.save_id'])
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
    .select((eb) =>
      eb
        .exists(
          eb
            .selectFrom('previzes')
            .select('previzes.id')
            .whereRef('previzes.segment_id', '=', 'shots.segment_id')
            .where('previzes.in_use', '=', true),
        )
        .as('has_previz'),
    )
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
    hasPreviz: Boolean(shot.has_previz),
  }));
  const stored: StoredStage =
    isSaved(scene, sceneId) && scene.content
      ? { ...scene.content, blockings: scene.blockings ?? {} }
      : NOTHING;
  // 只写了“想怎么站”、还没有摆的，人和机位都是空的，照样由程序先排。
  const arranged = stored.people.length > 0;
  const { people, shots: placed } = completeStage(arranged ? stored : null, {
    shots: infos,
    aspectRatio: scene.aspect_ratio,
  });
  const stage: Stage = {
    sceneId,
    workId: scene.work_id,
    episodeId: scene.episode_id,
    label: sceneLabel(scene.order, scene.place, scene.time),
    aspectRatio: scene.aspect_ratio,
    version: scene.version ?? 1,
    saveId: scene.save_id ?? sceneId,
    arranged,
    placed: stored.shots.flatMap(({ shotId }) =>
      infos.some((info) => info.shotId === shotId) ? shotId : [],
    ),
    unwritten: [],
    note: stored.note,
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
  const spots = arranged ? await planSpots(db, stage, stored.blockings) : [];
  stage.unwritten = spots.flatMap(({ shots: own, why }) => (why ? [] : own));
  return { stage, stored, spots };
}

type Changes = z.output<typeof stageChangesSchema>;

/**
 * 存一次。people 和 shots 按编号换掉，没有写到的不变。顺带把各段的“开场站位”写成舞台上的样子，照老办法拍的也用得上；主人自己
 * 写的、已经拍过的不动。版本不对时返回 409 和最新内容。
 */
export async function saveStage(
  db: Kysely<Database>,
  sceneId: string,
  { version, saveId, restores, ...given }: Changes,
): Promise<SavedStage> {
  return db.transaction().execute(async (trx) => {
    await lockSegments(trx, sceneId);
    const { stage: before, stored, spots: old } = await readWhole(trx, sceneId);
    // 没收到回答又发了一次的，已经存好了。
    if (before.saveId === saveId && before.version === version + 1) {
      return { ...before, before: stored, wrote: [], kept: [] };
    }
    if (before.version !== version) {
      throw new ApiError(409, 'version_conflict', '这一场的舞台刚被别人改过，你的修改还没有保存', {
        latest: before,
      });
    }
    checkChanges(before, given);
    const content = (restores as StoredStage | undefined) ?? merge(before, stored, given);
    const { blockings, ...rest } = content;
    const row = {
      ...{ content: JSON.stringify(rest), blockings: JSON.stringify(blockings) },
      ...{ version: version + 1, save_id: saveId },
    };
    await trx
      .insertInto('stages')
      .values({ scene_id: sceneId, work_id: before.workId, ...row })
      .onConflict((conflict) =>
        conflict.column('scene_id').doUpdateSet({ ...row, updated_at: sql<Date>`now()` }),
      )
      .execute();
    const { stage: after, spots } = await readWhole(trx, sceneId);
    if (restores) return { ...after, before: stored, wrote: [], kept: [] };
    const { wrote, kept, written } = await writeSpots(trx, spots, blockings);
    await trx
      .updateTable('stages')
      .set({ blockings: JSON.stringify(written) })
      .where('scene_id', '=', sceneId)
      .execute();
    // 不换的每次都说一遍会很吵，只在这一次本来该换的时候说。
    const wanted = new Map(old.map(({ segmentId, text }) => [segmentId, text]));
    return {
      ...{ ...after, unwritten: [], before: stored, wrote },
      kept: kept.flatMap(({ segmentId, text, ...one }) =>
        wanted.get(segmentId) === text ? [] : one,
      ),
    };
  });
}

/**
 * 只存摆过的：镜头是哪个摆过存哪个，别的以后照景别现排。人要一起存，他们站的地方是互相比着看的。现在不在这一场的人和镜头
 * 留着，不然暂时去掉一下，回来就要重摆。
 */
function merge(before: Stage, stored: StoredStage, given: Pick<Changes, keyof StageContent>) {
  const isPlaced = before.arranged || given.people !== undefined || given.shots !== undefined;
  /** 编号一样的换掉，先后不变；新的在后面。 */
  const join = <T>(base: readonly T[], next: readonly T[], key: (one: T) => string) => [
    ...base.map((one) => next.find((other) => key(other) === key(one)) ?? one),
    ...next.filter((one) => base.every((other) => key(other) !== key(one))),
  ];
  const personOf = ({ characterId }: StagePerson) => characterId;
  const people = join(before.people, given.people ?? [], personOf);
  return {
    note: given.note ?? stored.note,
    people: isPlaced ? join(stored.people, people, personOf) : [],
    shots: join(stored.shots, given.shots ?? [], ({ shotId }) => shotId),
    blockings: stored.blockings,
  };
}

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

/** 一段的开场站位和舞台上的样子不一样。why 是不能跟着换的原因，能换的为 null。 */
interface Spot {
  segmentId: string;
  shots: number[];
  now: string;
  saveId: string;
  /** 照舞台该写成这样。画面里没有出场的人时是空的。 */
  text: string;
  why: SavedStage['kept'][number]['why'] | null;
}

/**
 * 照舞台看，哪几段的开场站位该换。只看每一段的第一个镜头，只写它的出场里有的人：站位里提到没有出场的，就不能生成了。
 *
 * 能换的只有空的，和上一次由舞台写的（blockings，一字不差）。主人在镜头页的图上拖出来的，写法和程序的一样，靠格式分不出来。
 */
async function planSpots(
  db: Kysely<Database>,
  stage: Stage,
  blockings: Readonly<Record<string, string>>,
): Promise<Spot[]> {
  const { seen } = reviewStage(stage, stage.aspectRatio);
  const nameOf = (id: string) =>
    stage.characters.find(({ characterId }) => characterId === id)?.name ?? '';
  const segments = Map.groupBy(stage.infos, ({ segmentId }) => segmentId);
  const rows = await db
    .selectFrom('segments')
    .select(['id', 'blocking', 'save_id'])
    .select(
      // 合成一段、拆开之前拍过的也算：以后换回那时的分法，站位会跟着第一个镜头走，拍好的就过期了。
      sql<boolean>`exists (
        select from jobs join segments as own on own.id = jobs.segment_id
        where jobs.kind = 'video' and jobs.status not in ('failed', 'cancelled')
          and (own.id = segments.id or own.retired_shots &&
            array(select shots.id from shots where shots.segment_id = segments.id))
      )`.as('filmed'),
    )
    .where('id', '=', anyOf([...segments.keys()]))
    .execute();
  const english = await db
    .selectFrom('shots')
    .select('id')
    .where('id', '=', anyOf(stage.infos.map(({ shotId }) => shotId)))
    .where(sql<boolean>`coalesce(english ->> 'text', '') <> ''`)
    .execute();
  return [...segments].flatMap(([segmentId, infos]): Spot[] => {
    const [first] = infos;
    const row = rows.find(({ id }) => id === segmentId);
    if (!first || !row) return [];
    const people = (seen.get(first.shotId) ?? []).filter(({ characterId }) =>
      first.cast.includes(characterId),
    );
    const text = writeBlocking(spotsOf(people, nameOf));
    if (text === row.blocking || text.length > BLOCKING_MAX_LENGTH) return [];
    // 分法变过的段没有记过，这一场别的段记过同样的字，也是程序写的。
    const known = blockings[segmentId];
    const isOurs =
      row.blocking === '' ||
      (known === undefined
        ? Object.values(blockings).includes(row.blocking)
        : known === row.blocking);
    return [
      {
        ...{ segmentId, text, now: row.blocking, saveId: row.save_id },
        shots: infos.map(({ number }) => number),
        // 改了站位，拍好的会标过期，写好的英文也会对不上，所以都不动。先看这两样：自己写的，页面会告诉主人清空了就能
        // 换，这两样清空了反而会过期。
        why: row.filmed
          ? 'filmed'
          : english.some(({ id }) => id === first.shotId)
            ? 'english'
            : isOurs
              ? null
              : 'written',
      },
    ];
  });
}

/** 能换的都换好，返回换了哪几段、没有换哪几段，和现在哪些是程序写的。 */
async function writeSpots(
  trx: Transaction<Database>,
  spots: readonly Spot[],
  blockings: Readonly<Record<string, string>>,
): Promise<{
  wrote: SavedStage['wrote'];
  kept: (SavedStage['kept'][number] & Pick<Spot, 'segmentId' | 'text'>)[];
  written: Record<string, string>;
}> {
  const written = { ...blockings };
  const wrote: SavedStage['wrote'] = [];
  const kept: Awaited<ReturnType<typeof writeSpots>>['kept'] = [];
  for (const { segmentId, shots, now, text, why, saveId: beforeSaveId } of spots) {
    if (why) {
      kept.push({ segmentId, text, shots, why });
      continue;
    }
    const saveId = crypto.randomUUID();
    await trx
      .updateTable('segments')
      .set({ blocking: text, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', segmentId)
      .execute();
    written[segmentId] = text;
    wrote.push({ ...{ segmentId, shots, before: now, after: text }, ...{ saveId, beforeSaveId } });
  }
  return { wrote, kept, written };
}

/** 几个镜头的站位图，各是白模里的一帧。 */
export const stillsOf = (
  { people, aspectRatio }: Pick<Stage, 'people' | 'aspectRatio'>,
  shots: readonly StageShot[],
): Uint8Array[] => shots.map((shot) => encodeTrack(stageTrack(people, shot, aspectRatio)));
