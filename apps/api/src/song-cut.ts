import type { Database } from '@green-fruit/db';
import { DEFAULT_VIDEO_MODEL_ID, findVideoModel, type VideoModel } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  type CastMember,
  type CutShot,
  type CutShotInput,
  carryStarts,
  completeEnglish,
  cutProblem,
  DEFAULT_SONG,
  type FilmedSpan,
  type FinalSettings,
  filmedMs,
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
import { readReferences } from './references.ts';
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
type GivenShot = CutInput['shots'][number];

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

/** 这几个镜头从歌里的几时到几时，谁在唱。漫剧的镜头没有。 */
export async function readSpans(
  db: Db,
  where: { episodeId: string } | { shotIds: readonly string[] },
): Promise<Map<string, SongSpan>> {
  const rows = await db
    .selectFrom('song_spans')
    .select(['shot_id', 'start_ms', 'end_ms', 'singer_id'])
    .where((eb) =>
      'episodeId' in where
        ? eb('episode_id', '=', where.episodeId)
        : eb('shot_id', '=', anyOf(where.shotIds)),
    )
    .execute();
  return new Map(
    rows.map((row) => [
      row.shot_id,
      { startMs: row.start_ms, endMs: row.end_ms, singerId: row.singer_id },
    ]),
  );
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
    .select(['shots.id', 'shots.number', 'shots.segment_id', 'shots.size', 'shots.action'])
    .select(['shots.version', 'scenes.location_id'])
    .select(['span.start_ms', 'span.end_ms', 'span.singer_id'])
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
  return rows.map((row) => {
    const own = jobs.find(({ segment_id }) => segment_id === row.segment_id);
    return {
      ...{ id: row.id, number: row.number, size: row.size, action: row.action },
      ...{ startMs: row.start_ms, endMs: row.end_ms, singerId: row.singer_id },
      locationId: row.location_id,
      cast: cast.get(row.id) ?? [],
      videos: Number(own?.made ?? 0),
      isBusy: Number(own?.active ?? 0) > 0,
      version: row.version,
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
      const { music } = await readFinalCut(trx, episodeId);
      const song = await readSong(trx, episode.work_id, music);
      const shots = await readCutShots(trx, episodeId);
      // 没收到回答又来一次的，已经写好了。
      if (now.saveId === input.saveId)
        return { musicId: song?.musicId ?? null, shots: restoring(shots) };
      if (now.version !== input.version) return null;
      if (!song) throw new ApiError(409, 'not_ready', '还没有选歌，先在“歌”里选一首');
      if (song.musicId !== input.musicId) {
        throw new ApiError(409, 'version_conflict', '歌刚在别处换过，没有改切点。请看过新的再切');
      }
      const before = await replaceShots(trx, { episode, song, shots, given: input.shots });
      await bumpVersion(trx, episode, now.version, input.saveId);
      return { musicId: song.musicId, shots: before };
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
    .select(['version', 'save_id'])
    .where('episode_id', '=', episodeId)
    .executeTakeFirst();
  return { version: row?.version ?? 1, saveId: row?.save_id ?? episodeId };
};

async function bumpVersion(trx: Trx, episode: EpisodeRow, version: number, saveId: string) {
  const values = { version: version + 1, save_id: saveId, updated_at: new Date() };
  await trx
    .insertInto('song_cuts')
    .values({ episode_id: episode.id, work_id: episode.work_id, ...values })
    .onConflict((conflict) => conflict.column('episode_id').doUpdateSet(values))
    .execute();
}

/** 换成 given 这一版，返回怎样换回去。song_cuts 那一行要先有，所以在这里补。 */
async function replaceShots(
  trx: Trx,
  {
    episode,
    song,
    shots,
    given,
  }: {
    episode: EpisodeRow;
    song: NonNullable<SongCut['song']>;
    shots: readonly CutShot[];
    given: readonly GivenShot[];
  },
): Promise<CutShotInput[]> {
  const nowOf = new Map(shots.map((one) => [one.id, one]));
  const starts = given.map(({ startMs }) => startMs);
  const nameOf = (index: number) => {
    const number = nowOf.get(given[index]?.id ?? '')?.number ?? given[index]?.content?.number;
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
    const problem = cutProblem(starts, song.durationMs, nameOf);
    if (problem) throw new ApiError(400, 'invalid_input', `${problem}。没有改`);
  }
  if (new Set(given.map(({ id }) => id)).size !== given.length) {
    throw new ApiError(400, 'invalid_input', '同一个镜头写了两次。没有改');
  }
  const lost = given.find(({ id, content }) => !nowOf.has(id) && !content);
  if (lost) {
    throw new ApiError(409, 'version_conflict', '有的镜头刚在别处删掉了，没有改。请看过最新的再切');
  }
  const removed = shots.filter(({ id }) => !given.some((one) => one.id === id));
  const contents = await readContents(
    trx,
    removed.map(({ id }) => id),
  );
  const before = restoring(shots).map((one) => {
    const content = contents.get(one.id);
    return content ? { ...one, content } : one;
  });

  await removeShots(
    trx,
    removed.map(({ id }) => id),
  );
  if (given.length === 0) return before;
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
    if (row.now) await updateShot(trx, { ...row, now: row.now, locationId });
    else await insertShot(trx, episode, { ...row, content: row.content ?? {}, locationId });
  }
  await trx
    .insertInto('song_spans')
    .values(
      rows.map(({ id, startMs, endMs, singerId }) => ({
        ...{ shot_id: id, work_id: episode.work_id, episode_id: episode.id },
        ...{ start_ms: startMs, end_ms: endMs, singer_id: singerId },
      })),
    )
    .onConflict((conflict) =>
      conflict.column('shot_id').doUpdateSet((eb) => ({
        start_ms: eb.ref('excluded.start_ms'),
        end_ms: eb.ref('excluded.end_ms'),
        singer_id: eb.ref('excluded.singer_id'),
      })),
    )
    .execute();
  await castSingers(
    trx,
    episode.work_id,
    rows.filter(({ now, singerId }) => singerId && now?.singerId !== singerId),
  );
  return before;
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
  const {
    number: wanted,
    time = '',
    cast = [],
    cameraMove,
    cameraPosition,
    english,
    ...own
  } = content;
  const saveId = crypto.randomUUID();
  const scene = await trx
    .insertInto('scenes')
    .values({
      ...{ request_id: crypto.randomUUID(), save_id: saveId, work_id, episode_id: episodeId },
      ...{ location_id: row.locationId, position: row.position, time },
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
      ...{ duration_ms: durationOf(row), number: await numberFor(trx, work_id, wanted) },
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

/** 撤销时把删掉的放回来，用原来的编号；别的都用新的。 */
async function numberFor(trx: Trx, workId: string, wanted: number | undefined): Promise<number> {
  if (wanted !== undefined) {
    const isFree = await trx
      .selectFrom('works')
      .select('id')
      .where('id', '=', workId)
      .where('last_shot_number', '>=', wanted)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('shots')
              .select('shots.id')
              .where('work_id', '=', workId)
              .where('number', '=', wanted),
          ),
        ),
      )
      .executeTakeFirst();
    if (isFree) return wanted;
  }
  const { last_shot_number } = await trx
    .updateTable('works')
    .set((eb) => ({ last_shot_number: eb('last_shot_number', '+', 1) }))
    .where('id', '=', workId)
    .returning('last_shot_number')
    .executeTakeFirstOrThrow();
  return last_shot_number;
}

/** 删掉的镜头原来写了什么，撤销时照着放回来。 */
async function readContents(
  trx: Trx,
  shotIds: readonly string[],
): Promise<Map<string, NewShotContent>> {
  if (shotIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .select(['shots.id', 'number', 'size', 'camera_move', 'action', 'camera_position', 'lens'])
    .select(['composition', 'eyeline', 'focus', 'english', 'scenes.time'])
    .where('shots.id', '=', anyOf(shotIds))
    .execute();
  const cast = await readCast(trx, shotIds);
  return new Map(
    rows.map(({ id, camera_move, camera_position, english, ...own }) => [
      id,
      {
        ...own,
        cameraMove: camera_move,
        cameraPosition: camera_position,
        english: completeEnglish(english),
        cast: cast.get(id) ?? [],
      },
    ]),
  );
}

/** 连同它独占的段和场一起删。做过的视频和花费都留在生成记录里，和单独删一个镜头一样。 */
async function removeShots(trx: Trx, shotIds: readonly string[]): Promise<void> {
  if (shotIds.length === 0) return;
  const gone = await trx
    .deleteFrom('shots')
    .where('id', '=', anyOf(shotIds))
    .returning(['scene_id'])
    .execute();
  const sceneIds = gone.map(({ scene_id }) => scene_id);
  await trx.deleteFrom('segments').where('scene_id', '=', anyOf(sceneIds)).execute();
  await trx.deleteFrom('scenes').where('id', '=', anyOf(sceneIds)).execute();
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

/** 在唱的人一定在画面里：还没有出场的，用他的第一个造型加进去。还没有造型的先不加，拍之前会提醒。 */
async function castSingers(
  trx: Trx,
  workId: string,
  rows: readonly { id: string; singerId: string | null }[],
): Promise<void> {
  if (rows.length === 0) return;
  const looks = await trx
    .selectFrom('looks')
    .select(['id', 'character_id'])
    .where('work_id', '=', workId)
    .where('character_id', '=', anyOf(rows.flatMap(({ singerId }) => singerId ?? [])))
    .where('disabled_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const cast = await readCast(
    trx,
    rows.map(({ id }) => id),
  );
  for (const { id, singerId } of rows) {
    const own = cast.get(id) ?? [];
    const look = looks.find(({ character_id }) => character_id === singerId);
    if (!look || own.some(({ characterId }) => characterId === singerId)) continue;
    await trx
      .insertInto('shot_cast')
      .values({
        ...{ shot_id: id, work_id: workId, character_id: look.character_id, look_id: look.id },
        position: own.length + 1,
      })
      .execute();
    await trx
      .updateTable('shots')
      .set((eb) => ({ version: eb('version', '+', 1), save_id: crypto.randomUUID() }))
      .where('id', '=', id)
      .execute();
  }
}

// ---- 换歌 ----

/**
 * 选这支 MV 的歌，或者换一首：写进成片的设置，和剧集放歌是同一处。已经切过的，切点跟着歌词挪到新歌上，要人再看一遍。镜头和拍
 * 好的视频都留着。
 */
export async function chooseSong(
  db: Db,
  episodeId: string,
  { musicId, saveId, replaces }: SongChoice,
): Promise<Before> {
  const episode = await findMv(db, episodeId);
  return db
    .transaction()
    .execute(async (trx) => {
      await lockCut(trx, episode);
      const { version, ...cut } = await readFinalCut(trx, episodeId);
      const old = await readSong(trx, episode.work_id, cut.music);
      const shots = await readCutShots(trx, episodeId);
      const before = { musicId: old?.musicId ?? null, shots: restoring(shots) };
      if (cut.saveId === saveId || old?.musicId === musicId) return before;
      if ((old?.musicId ?? null) !== replaces) {
        throw new ApiError(409, 'version_conflict', '歌刚在别处换过，没有换。请看过现在这首再决定');
      }
      const { episodeId: _, saveId: __, ...settings } = cut;
      const values = {
        settings: JSON.stringify({ ...settings, music: { ...DEFAULT_SONG, musicId } }),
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
      const starts = carryStarts(
        shots.map(({ startMs }) => startMs),
        old,
        song,
      );
      await moveSpans(trx, shots, starts, song.durationMs);
      await bumpVersion(trx, episode, (await readVersion(trx, episodeId)).version, saveId);
      return before;
    })
    .catch((error) => {
      if (!violatesForeignKey(error)) throw error;
      throw new ApiError(400, 'invalid_input', '这部作品的音乐里没有这一首，可能已经删掉了');
    });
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
