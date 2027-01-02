import type { Database } from '@green-fruit/db';
import { DEFAULT_VIDEO_MODEL_ID, findVideoModel, type VideoModel } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  type CastMember,
  type CutShot,
  type CutShotInput,
  carryStarts,
  cutProblem,
  DEFAULT_SONG,
  type FilmedSpan,
  type FinalSettings,
  filmedMs,
  filmedSecondsOf,
  isSong,
  type NewShotContent,
  type Reference,
  type SongChoice,
  type SongCut,
  type SongCutSaved,
  type SongSpan,
  type songCutInputSchema,
  spansOf,
  type WorkKind,
} from '@green-fruit/shared';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { readConsistently } from './consistent-read.ts';
import { violatesForeignKey, violatesUnique } from './database-errors.ts';
import { ApiError } from './errors.ts';
import { readFinalCut, readMusics } from './final-cuts.ts';
import { fingerprintOf } from './freshness.ts';
import { readReferences } from './references.ts';
import { insertRows, readLinks } from './rescript-undo.ts';
import { readPreviewIn } from './timeline.ts';

/*
 * 照歌切：读和写一支 MV 的切点，换歌，见 ADR 0039。规则都在 packages/shared 的 song-cut.ts。
 *
 * MV 的一个镜头独占一场，场只用来记在哪里拍，所以场和镜头一样多，先后也一样。整支总是一起写：接得上、没有空，靠只写每个镜头
 * 从哪里开始来保证。
 */

type Db = Kysely<Database>;
type Trx = Transaction<Database>;
type CutInput = z.output<typeof songCutInputSchema>;

/** 第一次切、作品里又还没有地点时，先建一个，主人再改。 */
const FIRST_LOCATION = '主要地点';

/** 漫剧才有的事，MV 不能做。how 写明在 MV 里该怎么做。 */
export async function requireSeries(
  db: Db,
  from: { [Table in 'works' | 'episodes' | 'scenes' | 'shots' | 'segments']?: string },
  how: string,
): Promise<void> {
  for (const [table, id] of Object.entries(from) as [keyof typeof from, string][]) {
    const row = await db
      .selectFrom('works')
      .select('work_kind as kind')
      .where(
        'id',
        '=',
        table === 'works'
          ? id
          : (eb) => eb.selectFrom(table).select('work_id').where('id', '=', id),
      )
      .executeTakeFirst();
    if (row?.kind === 'mv') throw new ApiError(409, 'not_ready', how);
  }
}
export const CUT_BY_SONG = '这是 MV，镜头多长、有几个由歌里的切点定，请在“照歌切”里改';

interface EpisodeRow {
  id: string;
  work_id: string;
  work_name: string;
  kind: WorkKind;
  video_model: string;
}
async function findMv(db: Db, episodeId: string): Promise<EpisodeRow> {
  const row = await db
    .selectFrom('episodes')
    .innerJoin('works', 'works.id', 'episodes.work_id')
    .select(['episodes.id', 'works.id as work_id', 'works.name as work_name'])
    .select(['works.work_kind as kind', 'works.video_model'])
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一集');
  if (row.kind !== 'mv') throw new ApiError(409, 'not_ready', '只有 MV 才照着歌切，这是一部漫剧');
  return row;
}

// ---- 读 ----

/** 一个镜头的切点，和它是哪一集的。 */
export interface StoredSpan extends SongSpan {
  episodeId: string;
}
/** 这几个镜头从歌里的几时到几时，谁在唱。漫剧的镜头没有。 */
export async function readSpans(
  db: Db,
  where: { episodeId: string } | { shotIds: readonly string[] },
): Promise<Map<string, StoredSpan>> {
  const rows = await db
    .selectFrom('song_spans')
    .select(['shot_id', 'episode_id', 'start_ms', 'end_ms', 'singer_id'])
    .where((eb) =>
      'episodeId' in where
        ? eb('episode_id', '=', where.episodeId)
        : eb('shot_id', '=', anyOf(where.shotIds)),
    )
    .execute();
  return new Map(
    rows.map((row) => [
      row.shot_id,
      {
        ...{ startMs: row.start_ms, endMs: row.end_ms, singerId: row.singer_id },
        episodeId: row.episode_id,
      },
    ]),
  );
}

/** 用这个模型拍，一共拍多久：凑成它认的整数秒，最多到它能拍的。 */
export const filmedIn = (
  span: SongSpan,
  { capabilities: { minSeconds, maxSeconds } } = modelOf(''),
): number => Math.min(filmedSecondsOf(span, { min: minSeconds }), maxSeconds) * 1000;

/** 这几个镜头所在的 MV 各用着哪首歌的文件，按集。没有选歌的、漫剧的不在里面。 */
export async function readSongFiles(
  db: Db,
  spans: ReadonlyMap<string, StoredSpan>,
): Promise<Map<string, string>> {
  if (spans.size === 0) return new Map();
  const rows = await db
    .selectFrom('final_cuts as cut')
    .innerJoin('musics as music', 'music.id', 'cut.music_id')
    .select(['cut.episode_id', 'music.media_id'])
    .where(
      'cut.episode_id',
      '=',
      anyOf([...new Set([...spans.values()].map((one) => one.episodeId))]),
    )
    .execute();
  return new Map(rows.map((row) => [row.episode_id, row.media_id]));
}

/** 一集的歌，和对好的时间。没有选歌、选的只是背景音乐时为 null。 */
export async function readSong(
  db: Db,
  workId: string,
  music: FinalSettings['music'],
): Promise<SongCut['song']> {
  if (!music || !isSong(music)) return null;
  const own = (await readMusics(db, workId)).find(({ id }) => id === music.musicId);
  if (!own) return null;
  const details = await db
    .selectFrom('song_details')
    .select(['timing', 'vocals_id'])
    .where('media_id', '=', own.mediaId)
    .executeTakeFirst();
  return {
    ...{ musicId: own.id, name: own.name, mediaId: own.mediaId, durationMs: own.durationMs },
    vocalsId: details?.vocals_id ?? null,
    timing: details?.timing ?? null,
  };
}

export const readSongCut = (db: Db, runtime: ModelRuntime, episodeId: string): Promise<SongCut> =>
  readConsistently(db, async (snapshot): Promise<SongCut> => {
    const episode = await findMv(snapshot, episodeId);
    const { work_id: workId } = episode;
    const cut = await snapshot
      .selectFrom('song_cuts')
      .select(['version', 'save_id'])
      .where('episode_id', '=', episodeId)
      .executeTakeFirst();
    const { music } = await readFinalCut(snapshot, episodeId);
    const looks = await readReferences(snapshot, 'look', { workId });
    const locations = await readReferences(snapshot, 'location', { workId });
    const characters = await snapshot
      .selectFrom('characters')
      .select(['id', 'name'])
      .where('work_id', '=', workId)
      .where('disabled_at', 'is', null)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    const shots = await readCutShots(snapshot, episodeId);
    const { minSeconds, maxSeconds } = modelOf(episode.video_model).capabilities;
    return {
      episodeId,
      work: { id: workId, name: episode.work_name },
      version: cut?.version ?? 1,
      saveId: cut?.save_id ?? episodeId,
      song: await readSong(snapshot, workId, music),
      timeline: shots.length > 0 ? await readPreviewIn(snapshot, runtime, episodeId) : null,
      seconds: { min: minSeconds, max: maxSeconds },
      shots,
      characters: characters.map(({ id, name }) => ({
        ...{ id, name },
        imageId: pictureOf(looks.find((one) => one.character?.id === id && !one.disabledAt)),
      })),
      locations: locations
        .filter((one) => !one.disabledAt)
        .map((one) => ({ id: one.id, name: one.name, imageId: pictureOf(one) })),
    };
  });

const modelOf = (id: string) =>
  findVideoModel(id) ?? (findVideoModel(DEFAULT_VIDEO_MODEL_ID) as VideoModel);

/** 定稿里最认得出的一张：人用脸，地点用全景。还没有定稿的用参考图。 */
function pictureOf(one: Reference | undefined): string | null {
  const images = (one?.approved[0] ?? one)?.images ?? [];
  const best = images.find(({ purpose }) => purpose === 'face' || purpose === 'wide');
  return (best ?? images[0])?.id ?? null;
}

async function readCutShots(db: Db, episodeId: string): Promise<CutShot[]> {
  const rows = await db
    .selectFrom('song_spans as span')
    .innerJoin('shots', 'shots.id', 'span.shot_id')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .innerJoin('segments', 'segments.id', 'shots.segment_id')
    .select(['shots.id', 'shots.number', 'shots.segment_id', 'shots.size', 'shots.action'])
    .select(['shots.version', 'scenes.location_id', 'span.added_look_id'])
    .select(['span.start_ms', 'span.end_ms', 'span.singer_id'])
    // 别的写过的内容，只用来看之后又改过没有。
    .select(['shots.camera_move', 'shots.camera_position', 'shots.lens', 'shots.composition'])
    .select(['shots.eyeline', 'shots.focus', 'shots.english', 'scenes.time', 'segments.blocking'])
    .select(['segments.video_model', 'segments.speaking'])
    .select(
      sql<string | null>`(select id from previzes where segment_id = segments.id and in_use)`.as(
        'previz_id',
      ),
    )
    .select(
      sql<string | null>`(select job_id from selections where segment_id = segments.id
        order by created_at desc, id desc limit 1)`.as('selected_id'),
    )
    .where('span.episode_id', '=', episodeId)
    .orderBy('span.start_ms')
    .execute();
  const cast = await readCast(
    db,
    rows.map(({ id }) => id),
  );
  const jobs = await db
    .selectFrom('jobs')
    .select(['segment_id'])
    .select((eb) => [
      eb.fn.countAll<number>().filterWhere('status', '=', 'succeeded').as('made'),
      eb.fn
        .countAll<number>()
        .filterWhere('status', 'in', [...ACTIVE_STATUSES])
        .as('active'),
    ])
    .where('kind', '=', 'video')
    .where('segment_id', '=', anyOf(rows.map((row) => row.segment_id)))
    .groupBy('segment_id')
    .execute();
  return rows.map(({ id, number, segment_id, version, location_id, ...row }) => {
    const { start_ms: startMs, end_ms: endMs, singer_id: singerId, added_look_id, ...own } = row;
    const counted = jobs.find((one) => one.segment_id === segment_id);
    const made = {
      videos: Number(counted?.made ?? 0),
      isBusy: Number(counted?.active ?? 0) > 0,
    };
    const members = cast.get(id) ?? [];
    return {
      ...{ id, number, version, size: row.size, action: row.action },
      ...{ startMs, endMs, singerId, locationId: location_id, cast: members, ...made },
      isCastAdded: added_look_id !== null,
      // 选他在唱时自动加进来的不算写过。
      seen: fingerprintOf([own, members.filter(({ lookId }) => lookId !== added_look_id), made]),
    };
  });
}

async function readCast(db: Db, shotIds: readonly string[]): Promise<Map<string, CastMember[]>> {
  const rows = await db
    .selectFrom('shot_cast')
    .select(['shot_id', 'character_id as characterId', 'look_id as lookId'])
    .where('shot_id', '=', anyOf(shotIds))
    .orderBy('position')
    .execute();
  return new Map(
    [...Map.groupBy(rows, ({ shot_id }) => shot_id)].map(([id, own]) => [
      id,
      own.map(({ characterId, lookId }) => ({ characterId, lookId })),
    ]),
  );
}

// ---- 写 ----

/** 写之前的那一版，交回去就能恢复。 */
type Before = SongCutSaved['before'];
/**
 * 换歌之前的切点。starts 是离开每一首时各个镜头从哪里开始，没有再挪过的，换回去就原样放回，不会来回算一次差一点。from 是上一首，
 * isRough 是换的时候还没有对过歌词，只按长短挪的。自己挪过切点之后，这些都不算数了。
 */
interface Carried {
  from: string;
  isRough: boolean;
  starts: Record<string, Record<string, number>>;
}

/** 先锁住作品和这一集，再读再核对：提交生成、换歌和别处挪切点都排在后面。 */
async function lockCut(trx: Trx, { id, work_id: workId }: EpisodeRow): Promise<void> {
  await trx.selectFrom('works').select('id').where('id', '=', workId).forNoKeyUpdate().execute();
  await trx.selectFrom('episodes').select('id').where('id', '=', id).forNoKeyUpdate().execute();
  const scenes = await trx
    .selectFrom('scenes')
    .select('id')
    .where('episode_id', '=', id)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  await trx
    .selectFrom('segments')
    .select('id')
    .where('scene_id', '=', anyOf(scenes.map((scene) => scene.id)))
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
}

/** 交一整版。返回 null 是别处先改过了，没有写。 */
export async function writeSongCut(
  db: Db,
  episodeId: string,
  input: CutInput,
): Promise<Before | null> {
  const episode = await findMv(db, episodeId);
  return db
    .transaction()
    .execute(async (trx) => {
      await lockCut(trx, episode);
      const now = await readVersion(trx, episodeId);
      // 没收到回答又来一次的，已经写好了，返回那一次写之前的。
      if (now.saveId === input.saveId && now.before) return now.before;
      const { music } = await readFinalCut(trx, episodeId);
      const song = await readSong(trx, episode.work_id, music);
      const shots = await readCutShots(trx, episodeId);
      if (now.version !== input.version) return null;
      if (!song) throw new ApiError(409, 'not_ready', '还没有选歌，先在“歌”里选一首');
      if (song.musicId !== input.musicId) {
        throw new ApiError(409, 'version_conflict', '歌刚在别处换过，没有改切点。请看过新的再切');
      }
      const before = { musicId: song.musicId, shots: restoring(shots) };
      await replaceShots(trx, { episode, song, shots, input });
      const isMoved =
        input.shots.length !== shots.length ||
        input.shots.some(({ id, startMs }, at) => {
          const was = shots[at];
          return was?.id !== id || was.startMs !== startMs;
        });
      await bumpVersion(trx, episode, {
        ...{ version: now.version, saveId: input.saveId, before },
        carried: isMoved ? null : now.carried,
      });
      return before;
    })
    .catch((error) => {
      if (violatesForeignKey(error)) {
        throw new ApiError(400, 'invalid_input', '选的人或者地点已经不在了，请重新选');
      }
      if (violatesUnique(error, 'shots_pkey')) {
        throw new ApiError(400, 'invalid_input', '新镜头的编号已经用过了，请刷新再试');
      }
      throw error;
    });
}

const restoring = (shots: readonly CutShot[]): CutShotInput[] =>
  shots.map(({ id, startMs, singerId, locationId }) => ({ id, startMs, singerId, locationId }));

const readVersion = async (db: Db, episodeId: string) => {
  const row = await db
    .selectFrom('song_cuts')
    .select(['version', 'save_id', 'before', 'carried'])
    .where('episode_id', '=', episodeId)
    .executeTakeFirst();
  return {
    ...{ version: row?.version ?? 1, saveId: row?.save_id ?? episodeId },
    before: (row?.before ?? null) as Before | null,
    carried: (row?.carried ?? null) as Carried | null,
  };
};

async function bumpVersion(
  trx: Trx,
  episode: EpisodeRow,
  {
    version,
    saveId,
    before,
    carried,
  }: { version: number; saveId: string; before: Before; carried: Carried | null },
) {
  const values = {
    ...{ version: version + 1, save_id: saveId, updated_at: new Date() },
    before: JSON.stringify(before),
    carried: carried && JSON.stringify(carried),
  };
  await trx
    .insertInto('song_cuts')
    .values({ episode_id: episode.id, work_id: episode.work_id, ...values })
    .onConflict((conflict) => conflict.column('episode_id').doUpdateSet(values))
    .execute();
}

/** 换成交上来的这一版。song_cuts 那一行要先有，所以在这里补。 */
async function replaceShots(
  trx: Trx,
  {
    episode,
    song,
    shots,
    input: { shots: given, removes },
  }: {
    episode: EpisodeRow;
    song: NonNullable<SongCut['song']>;
    shots: readonly CutShot[];
    input: CutInput;
  },
): Promise<void> {
  const nowOf = new Map(shots.map((one) => [one.id, one]));
  const kept = new Set(given.map(({ id }) => id));
  const stored = await readRemoved(
    trx,
    episode.id,
    given.flatMap(({ id }) => (nowOf.has(id) ? [] : id)),
  );
  const starts = given.map(({ startMs }) => startMs);
  const nameOf = (index: number) => {
    const id = given[index]?.id ?? '';
    const number = nowOf.get(id)?.number ?? stored.get(id)?.shot.number;
    return number ? `镜头 ${number}` : `第 ${index + 1} 个镜头`;
  };
  if (given.length > 0) {
    if (!song.timing) {
      throw new ApiError(
        409,
        'not_ready',
        '这首歌还没有对过歌词，不知道哪里在唱什么。先在“歌”里对好',
      );
    }
    const problem = cutProblem(starts, song.durationMs, nameOf, (index) => {
      const was = nowOf.get(given[index]?.id ?? '');
      return was && was.endMs - was.startMs;
    });
    if (problem) throw new ApiError(400, 'invalid_input', `${problem}。没有改`);
  }
  if (kept.size !== given.length) {
    throw new ApiError(400, 'invalid_input', '同一个镜头写了两次。没有改');
  }
  const lost = given.find(({ id, content }) => !nowOf.has(id) && !stored.has(id) && !content);
  if (lost) {
    throw new ApiError(409, 'version_conflict', '有的镜头刚在别处删掉了，没有改。请看过最新的再切');
  }
  const removed = shots.filter(({ id }) => !kept.has(id));
  // 主人做过的不能没有提示就没了：去掉哪几个要写明，而且和他看到的一样。
  const unseen = removed.filter(({ id, seen }) =>
    removes.every((one) => one.id !== id || one.seen !== seen),
  );
  if (unseen.length > 0) {
    const numbers = unseen.map(({ number }) => number).join('、');
    const message = `镜头 ${numbers} 刚在别处新加、写过或者拍过，去掉就没有了，所以没有改。请看过最新的再切`;
    throw new ApiError(409, 'version_conflict', message);
  }
  await removeShots(trx, episode, removed);
  if (given.length === 0) return;
  const added = await readAddedLooks(trx, episode.id);
  const spans = spansOf(starts, song.durationMs);
  const rows = given.map((one, index) => ({
    ...one,
    ...(spans[index] as { startMs: number; endMs: number }),
    now: nowOf.get(one.id),
    position: index + 1,
  }));
  const places = await usablePlaces(trx, episode.work_id, rows);
  await trx
    .insertInto('song_cuts')
    .values({ episode_id: episode.id, work_id: episode.work_id, version: 2, save_id: episode.id })
    .onConflict((conflict) => conflict.column('episode_id').doNothing())
    .execute();
  for (const row of rows) {
    const locationId = places.get(row.id) as string;
    const own = stored.get(row.id);
    if (own) await restoreShot(trx, own, { ...row, locationId });
    else if (row.now) await updateShot(trx, { ...row, now: row.now, locationId });
    else await insertShot(trx, episode, { ...row, content: row.content ?? {}, locationId });
  }
  const members = await castSingers(
    trx,
    episode.work_id,
    rows.map(({ id, singerId, now }) => {
      const own = stored.get(id);
      return {
        ...{ id, singerId, was: own ? own.span.singer_id : (now?.singerId ?? null) },
        addedLookId: own ? own.span.added_look_id : (added.get(id) ?? null),
      };
    }),
  );
  await trx
    .insertInto('song_spans')
    .values(
      rows.map(({ id, startMs, endMs, singerId }) => ({
        ...{ shot_id: id, work_id: episode.work_id, episode_id: episode.id },
        ...{ start_ms: startMs, end_ms: endMs, singer_id: singerId },
        added_look_id: members.get(id) ?? null,
      })),
    )
    .onConflict((conflict) =>
      conflict.column('shot_id').doUpdateSet((eb) => ({
        start_ms: eb.ref('excluded.start_ms'),
        end_ms: eb.ref('excluded.end_ms'),
        singer_id: eb.ref('excluded.singer_id'),
        added_look_id: eb.ref('excluded.added_look_id'),
      })),
    )
    .execute();
}

const readAddedLooks = async (trx: Trx, episodeId: string) => {
  const rows = await trx
    .selectFrom('song_spans')
    .select(['shot_id', 'added_look_id'])
    .where('episode_id', '=', episodeId)
    .execute();
  return new Map(rows.map((row) => [row.shot_id, row.added_look_id]));
};

// ---- 去掉的镜头，和放回来 ----

/** 去掉的一个镜头，原来的整行，和它的段上拍过、选用过、排过的。 */
interface RemovedRows {
  scene: object;
  segment: object;
  shot: { number: number };
  cast: { look_id: string }[];
  span: { singer_id: string | null; added_look_id: string | null };
  links: Awaited<ReturnType<typeof readLinks>>;
}

async function readRemoved(
  trx: Trx,
  episodeId: string,
  shotIds: readonly string[],
): Promise<Map<string, RemovedRows>> {
  if (shotIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('song_cut_removed')
    .select(['shot_id', 'rows'])
    .where('episode_id', '=', episodeId)
    .where('shot_id', '=', anyOf(shotIds))
    .execute();
  return new Map(rows.map((row) => [row.shot_id, row.rows as RemovedRows]));
}

/** 连同它独占的段和场一起删。整行先留下来：撤销时照原来的放回去，拍过的和选用的也接得回来。 */
async function removeShots(
  trx: Trx,
  { id: episodeId, work_id }: EpisodeRow,
  shots: readonly CutShot[],
): Promise<void> {
  if (shots.length === 0) return;
  const ids = shots.map(({ id }) => id);
  const { rows } = await sql<{ id: string; rows: Omit<RemovedRows, 'links'>; segment_id: string }>`
    select shots.id, shots.segment_id, jsonb_build_object(
      'scene', to_jsonb(scenes), 'segment', to_jsonb(segments), 'shot', to_jsonb(shots),
      'span', to_jsonb(span),
      'cast', (select coalesce(jsonb_agg(to_jsonb(member) order by member.position), '[]')
        from shot_cast as member where member.shot_id = shots.id)) as rows
    from shots
    join scenes on scenes.id = shots.scene_id
    join segments on segments.id = shots.segment_id
    join song_spans as span on span.shot_id = shots.id
    where shots.id = ${anyOf(ids)}`.execute(trx);
  for (const { id, rows: own, segment_id } of rows) {
    const links = await readLinks(trx, { shotIds: [id], segmentIds: [segment_id], lineIds: [] });
    const values = { rows: JSON.stringify({ ...own, links }), removed_at: new Date() };
    await trx
      .insertInto('song_cut_removed')
      .values({ shot_id: id, work_id, episode_id: episodeId, ...values })
      .onConflict((conflict) => conflict.column('shot_id').doUpdateSet(values))
      .execute();
  }
  const gone = await trx
    .deleteFrom('shots')
    .where('id', '=', anyOf(ids))
    .returning(['scene_id'])
    .execute();
  const sceneIds = gone.map(({ scene_id }) => scene_id);
  await trx.deleteFrom('segments').where('scene_id', '=', anyOf(sceneIds)).execute();
  await trx.deleteFrom('scenes').where('id', '=', anyOf(sceneIds)).execute();
}

/** 去掉过的照原来的整行放回来，拍过的、选用的和白模都接上。出场的人里，造型已经删掉的不放。 */
async function restoreShot(
  trx: Trx,
  { scene, segment, shot, cast, links }: RemovedRows,
  row: PlacedShot,
): Promise<void> {
  const now = { updated_at: new Date() };
  const position = { position: row.position, location_id: row.locationId };
  await insertRows('scenes', [{ ...scene, ...position, ...now }]).execute(trx);
  await insertRows('segments', [{ ...segment, ...now }]).execute(trx);
  await insertRows('shots', [{ ...shot, ...now, duration_ms: durationOf(row) }]).execute(trx);
  const looks = await trx
    .selectFrom('looks')
    .select('id')
    .where('id', '=', anyOf(cast.map(({ look_id }) => look_id)))
    .execute();
  const usable = cast.filter(({ look_id }) => looks.some(({ id }) => id === look_id));
  if (usable.length > 0) await insertRows('shot_cast', usable).execute(trx);
  await sql`
    update jobs set segment_id = old.segment_id, shot_id = old.shot_id
    from jsonb_to_recordset(${JSON.stringify(links.links)}::jsonb)
      as old (id uuid, segment_id uuid, shot_id uuid)
    where jobs.id = old.id`.execute(trx);
  for (const previz of links.previzes) {
    await trx
      .updateTable('previzes')
      .set({ segment_id: previz.segment_id })
      .where('id', '=', previz.id)
      .execute();
  }
  for (const { segment_id, job_id, selected_by } of links.selections) {
    await trx
      .insertInto('selections')
      .columns(['work_id', 'segment_id', 'job_id', 'selected_by'])
      .expression((eb) =>
        eb
          .selectFrom('jobs')
          .select(['work_id', eb.val(segment_id).as('segment_id'), 'id'])
          .select(eb.val(selected_by).as('selected_by'))
          .where('id', '=', job_id),
      )
      .execute();
  }
  await trx.deleteFrom('song_cut_removed').where('shot_id', '=', row.id).execute();
}

interface PlacedShot extends SongSpan {
  id: string;
  position: number;
  locationId: string;
}
/** 镜头的时长跟着切点写，别处就不用另有一套读法。最多一位小数，往上凑。 */
const durationOf = (span: SongSpan) => Math.ceil(filmedMs(span) / 100) * 100;

async function updateShot(trx: Trx, { now, ...row }: PlacedShot & { now: CutShot }) {
  const scene = (query: 'position' | 'place') =>
    trx
      .updateTable('scenes')
      .set(
        query === 'position'
          ? { position: row.position }
          : { location_id: row.locationId, save_id: crypto.randomUUID() },
      )
      .$if(query === 'place', (one) => one.set((eb) => ({ version: eb('version', '+', 1) })))
      .where('id', '=', (eb) => eb.selectFrom('shots').select('scene_id').where('id', '=', row.id));
  await scene('position').where('position', '!=', row.position).execute();
  if (now.locationId !== row.locationId) await scene('place').execute();
  // 和先后一样不动 version：时长在 MV 里改不了，不会盖掉谁写的。
  await trx
    .updateTable('shots')
    .set({ duration_ms: durationOf(row) })
    .where('id', '=', row.id)
    .where('duration_ms', '!=', durationOf(row))
    .execute();
}

async function insertShot(
  trx: Trx,
  { id: episodeId, work_id }: EpisodeRow,
  { content, ...row }: PlacedShot & { content: NewShotContent },
) {
  const { cast = [], cameraMove, cameraPosition, english, ...own } = content;
  const saveId = crypto.randomUUID();
  const scene = await trx
    .insertInto('scenes')
    .values({
      ...{ request_id: crypto.randomUUID(), save_id: saveId, work_id, episode_id: episodeId },
      ...{ location_id: row.locationId, position: row.position, time: '' },
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const segment = await trx
    .insertInto('segments')
    .values({ work_id, scene_id: scene.id, save_id: saveId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('shots')
    .values({
      ...{ id: row.id, request_id: crypto.randomUUID(), save_id: saveId, work_id },
      ...{ scene_id: scene.id, segment_id: segment.id, position: 1 },
      ...{ duration_ms: durationOf(row), number: await nextNumber(trx, work_id) },
      ...own,
      camera_move: cameraMove ?? null,
      camera_position: cameraPosition ?? '',
      english: english ? JSON.stringify(english) : null,
    })
    .execute();
  if (cast.length === 0) return;
  await trx
    .insertInto('shot_cast')
    .values(
      cast.map(({ characterId, lookId }, index) => ({
        ...{ shot_id: row.id, work_id, character_id: characterId, look_id: lookId },
        position: index + 1,
      })),
    )
    .execute();
}

/** 编号从作品里取，只增不减。 */
async function nextNumber(trx: Trx, workId: string): Promise<number> {
  const { last_shot_number } = await trx
    .updateTable('works')
    .set((eb) => ({ last_shot_number: eb('last_shot_number', '+', 1) }))
    .where('id', '=', workId)
    .returning('last_shot_number')
    .executeTakeFirstOrThrow();
  return last_shot_number;
}

/** 每个镜头在哪里拍。没有写的用作品里的第一个地点，一个都没有就先建一个。 */
async function usablePlaces(
  trx: Trx,
  workId: string,
  rows: readonly { id: string; locationId: string | null; now: CutShot | undefined }[],
): Promise<Map<string, string>> {
  const known = await trx
    .selectFrom('locations')
    .select(['id', 'name', 'disabled_at'])
    .where('work_id', '=', workId)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  for (const { locationId, now } of rows) {
    if (!locationId || locationId === now?.locationId) continue;
    const place = known.find(({ id }) => id === locationId);
    if (!place) throw new ApiError(400, 'invalid_input', '没有这个地点，请重新选');
    if (place.disabled_at) {
      throw new ApiError(409, 'disabled', `地点“${place.name}”已停用，请先恢复或换一个`);
    }
  }
  let first = known.find(({ disabled_at }) => !disabled_at)?.id;
  if (!first && rows.some(({ locationId, now }) => !(locationId ?? now?.locationId))) {
    const requestId = crypto.randomUUID();
    const taken = known.some(({ name }) => name === FIRST_LOCATION);
    const made = await trx
      .insertInto('locations')
      .values({
        ...{ request_id: requestId, save_id: requestId, work_id: workId, description: '' },
        name: taken ? `${FIRST_LOCATION} ${known.length + 1}` : FIRST_LOCATION,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    first = made.id;
  }
  return new Map(
    rows.map(({ id, locationId, now }) => [id, locationId ?? now?.locationId ?? first ?? '']),
  );
}

/**
 * 在唱的人一定在画面里：还没有出场的，用他的第一个造型加进去；换了人、改成不唱的，把自动加的那个拿走，主人自己加的不动。还没有造
 * 型的先不加，拍之前会提醒。返回每个镜头里自动加的是哪个造型。
 */
async function castSingers(
  trx: Trx,
  workId: string,
  rows: readonly {
    id: string;
    singerId: string | null;
    was: string | null;
    addedLookId: string | null;
  }[],
): Promise<Map<string, string | null>> {
  const added = new Map(rows.map(({ id, addedLookId }) => [id, addedLookId]));
  const changed = rows.filter(({ singerId, was }) => singerId !== was);
  if (changed.length === 0) return added;
  const looks = await trx
    .selectFrom('looks')
    .select(['id', 'character_id'])
    .where('work_id', '=', workId)
    .where('character_id', '=', anyOf(changed.flatMap(({ singerId }) => singerId ?? [])))
    .where('disabled_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const cast = await readCast(
    trx,
    changed.map(({ id }) => id),
  );
  for (const { id, singerId, was, addedLookId } of changed) {
    const own = cast.get(id) ?? [];
    const leaving = own.find(
      ({ characterId, lookId }) => characterId === was && lookId === addedLookId,
    );
    if (leaving) {
      await trx
        .deleteFrom('shot_cast')
        .where('shot_id', '=', id)
        .where('character_id', '=', leaving.characterId)
        .execute();
    }
    const isIn = own.some(({ characterId }) => characterId === singerId);
    const look = isIn ? undefined : looks.find(({ character_id }) => character_id === singerId);
    added.set(id, look?.id ?? null);
    if (look) {
      await trx
        .insertInto('shot_cast')
        .values({
          ...{ shot_id: id, work_id: workId, character_id: look.character_id, look_id: look.id },
          position: sql<number>`(select coalesce(max(position), 0) + 1 from shot_cast
            where shot_id = ${id})`,
        })
        .execute();
    }
    if (!leaving && !look) continue;
    await trx
      .updateTable('shots')
      .set((eb) => ({ version: eb('version', '+', 1), save_id: crypto.randomUUID() }))
      .where('id', '=', id)
      .execute();
  }
  return added;
}

// ---- 换歌 ----

/**
 * 选这支 MV 的歌，或者换一首：写进成片的设置，和剧集放歌是同一处，只换哪一首，音量那些不动。已经切过的，切点跟着歌词挪到新歌上，
 * 要人再看一遍；换回以前那首、中间又没有自己挪过的，原样放回去。镜头和拍好的视频都留着。
 */
export async function chooseSong(
  db: Db,
  episodeId: string,
  { musicId, saveId, replaces, realigns = false }: SongChoice,
): Promise<Before> {
  const episode = await findMv(db, episodeId);
  return db
    .transaction()
    .execute(async (trx) => {
      await lockCut(trx, episode);
      const { version, ...final } = await readFinalCut(trx, episodeId);
      const old = await readSong(trx, episode.work_id, final.music);
      const shots = await readCutShots(trx, episodeId);
      const now = await readVersion(trx, episodeId);
      if (final.saveId === saveId || now.saveId === saveId) {
        // 没收到回答又来一次的。没有镜头时切点没有动过，前面那一首就是 replaces。
        return now.saveId === saveId && now.before
          ? now.before
          : { musicId: replaces, shots: restoring(shots) };
      }
      const before = { musicId: old?.musicId ?? null, shots: restoring(shots) };
      if (realigns) {
        await realign(trx, episode, { old, shots, now, saveId, musicId, before });
        return before;
      }
      if (old?.musicId === musicId) return before;
      if ((old?.musicId ?? null) !== replaces) {
        throw new ApiError(409, 'version_conflict', '歌刚在别处换过，没有换。请看过现在这首再决定');
      }
      const { episodeId: _, saveId: __, ...settings } = final;
      const music = { ...(isSong(final.music) ? final.music : DEFAULT_SONG), musicId, fromMs: 0 };
      const values = {
        settings: JSON.stringify({ ...settings, music: { ...music, atMs: undefined } }),
        ...{ version: version + 1, save_id: saveId, updated_at: new Date() },
      };
      await trx
        .insertInto('final_cuts')
        .values({ episode_id: episodeId, work_id: episode.work_id, ...values })
        .onConflict((conflict) => conflict.column('episode_id').doUpdateSet(values))
        .execute();
      if (!old || shots.length === 0) return before;
      const song = await readSong(trx, episode.work_id, { ...DEFAULT_SONG, musicId });
      if (!song) throw new ApiError(404, 'not_found', '没有这首歌，可能已经删掉了');
      const starts = {
        ...now.carried?.starts,
        [old.musicId]: Object.fromEntries(shots.map(({ id, startMs }) => [id, startMs])),
      };
      const known = startsFor(starts[musicId], shots);
      await moveSpans(
        trx,
        shots,
        known ??
          carryStarts(
            shots.map(({ startMs }) => startMs),
            old,
            song,
          ),
        song.durationMs,
      );
      const isRough = !known && old.timing !== null && song.timing === null;
      await bumpVersion(trx, episode, {
        ...{ version: now.version, saveId, before },
        carried: { from: old.musicId, isRough, starts },
      });
      return before;
    })
    .catch((error) => {
      if (!violatesForeignKey(error)) throw error;
      throw new ApiError(400, 'invalid_input', '这部作品的音乐里没有这一首，可能已经删掉了');
    });
}

/** 记着的那一份还能不能用：镜头一个不多、一个不少。 */
function startsFor(
  known: Record<string, number> | undefined,
  shots: readonly CutShot[],
): number[] | null {
  if (!known || Object.keys(known).length !== shots.length) return null;
  const starts = shots.flatMap(({ id }) => known[id] ?? []);
  return starts.length === shots.length ? starts : null;
}

/** 换歌时还没有对过歌词，切点只按长短挪了。现在对好了，从上一首照每句歌词重新挪一次。 */
async function realign(
  trx: Trx,
  episode: EpisodeRow,
  {
    old: song,
    shots,
    now,
    saveId,
    musicId,
    before,
  }: {
    old: SongCut['song'];
    shots: readonly CutShot[];
    now: Awaited<ReturnType<typeof readVersion>>;
    saveId: string;
    musicId: string;
    before: Before;
  },
) {
  const { carried } = now;
  const from = carried && startsFor(carried.starts[carried.from], shots);
  const source =
    carried && (await readSong(trx, episode.work_id, { ...DEFAULT_SONG, musicId: carried.from }));
  if (!song?.timing || song.musicId !== musicId || !carried?.isRough || !from || !source) {
    const message = '切点之后又挪过，或者歌又换过，不能照歌词重新挪。没有改';
    throw new ApiError(409, 'version_conflict', message);
  }
  await moveSpans(trx, shots, carryStarts(from, source, song), song.durationMs);
  await bumpVersion(trx, episode, {
    ...{ version: now.version, saveId, before },
    carried: { ...carried, isRough: false },
  });
}

/** 刚换过歌的：能不能照歌词重新挪，换回去是哪一首。给“歌”那一页用。 */
export async function readCarried(
  db: Db,
  episodeId: string,
): Promise<{ canRealign: boolean; previousMusicId: string | null }> {
  const { carried } = await readVersion(db, episodeId);
  return { canRealign: carried?.isRough === true, previousMusicId: carried?.from ?? null };
}

/** 只挪切点，别的都不动。新的那首可能还没有对过歌词，所以不从 replaceShots 走。 */
async function moveSpans(
  trx: Trx,
  shots: readonly CutShot[],
  starts: readonly number[],
  durationMs: number,
) {
  const spans = spansOf(starts, durationMs);
  for (const [index, { id, singerId }] of shots.entries()) {
    const span = spans[index];
    if (!span) continue;
    await trx
      .updateTable('song_spans')
      .set({ start_ms: span.startMs, end_ms: span.endMs })
      .where('shot_id', '=', id)
      .execute();
    await trx
      .updateTable('shots')
      .set({ duration_ms: durationOf({ ...span, singerId }) })
      .where('id', '=', id)
      .execute();
  }
}

/** MV 的成片设置里，歌由“歌”那一步定，从头放到尾，不能在成片页换掉或者挪开。对不上就不能写。 */
export async function requireSameSong(
  db: Db,
  episodeId: string,
  before: FinalSettings['music'],
  wanted: FinalSettings['music'] | undefined,
): Promise<void> {
  if (wanted === undefined) return;
  const same =
    wanted !== null &&
    before !== null &&
    wanted.musicId === before.musicId &&
    isSong(wanted) &&
    wanted.fromMs === 0 &&
    !wanted.atMs;
  if (same) return;
  await requireSeries(
    db,
    { episodes: episodeId },
    '这是 MV，整支照着一首歌从头放到尾。换歌请到“歌”那一步，切点会跟着挪',
  );
}

/** 现在用的视频照着歌的哪一截拍的。没有记的不在里面。 */
export async function readFilmedSpans(
  db: Db,
  jobIds: readonly string[],
): Promise<Map<string, FilmedSpan>> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', sql<FilmedSpan | null>`input->'snapshot'->'span'`.as('span')])
    .where('id', '=', anyOf(jobIds))
    .execute();
  return new Map(rows.flatMap(({ id, span }) => (span ? [[id, span]] : [])));
}
