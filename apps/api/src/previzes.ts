import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import { FPS, type Side, TRACK_CONTENT_TYPE } from '@green-fruit/previz';
import {
  type Made,
  makePreviz,
  PrevizCodeError,
  type Shown,
  TooBusyError,
} from '@green-fruit/previz/node';
import {
  type AspectRatio,
  type newPrevizInputSchema,
  PREVIZ_SIZES,
  type Previz,
  type PrevizShot,
  type SavedPreviz,
  type SegmentPreviz,
  seconds,
} from '@green-fruit/shared';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { z } from 'zod';
import { ApiError } from './errors.ts';
import { whyNoSegment } from './segments.ts';

/** 视频模型一次最多 30 秒，更长的用不上，也要画很久。 */
const MAX_MS = 30_000;

type Row = Selectable<Database['previzes']>;
const toVersion = (row: Pick<Row, 'id' | 'number' | 'created_at' | 'shots'>) => ({
  id: row.id,
  number: row.number,
  createdAt: row.created_at.toISOString(),
  durationMs: row.shots.at(-1)?.endMs ?? 0,
});
const toPreviz = (row: Row): Previz => ({
  ...toVersion(row),
  code: row.code,
  shots: row.shots,
  people: row.people,
  beats: row.beats,
  trackId: row.track_id,
  videoId: row.video_id,
  problem: row.problem,
});

/** 一段首尾相接的镜头，和拼提示词时排的一样。 */
export function toPrevizShots(shots: readonly { id: string; durationMs: number }[]): PrevizShot[] {
  let end = 0;
  return shots.map(({ id, durationMs }) => {
    const startMs = end;
    end += durationMs;
    return { id, startMs, endMs: end };
  });
}

/** 白模照着做的镜头和现在的不一样时，说明哪里不一样。一样时为空。 */
export function describeMismatch(made: readonly PrevizShot[], now: readonly PrevizShot[]): string {
  const lengthOf = (shots: readonly PrevizShot[]) => shots.at(-1)?.endMs ?? 0;
  const same =
    made.length === now.length &&
    made.every(
      ({ id, startMs, endMs }, index) =>
        id === now[index]?.id && startMs === now[index]?.startMs && endMs === now[index]?.endMs,
    );
  if (same) return '';
  if (made.map(({ id }) => id).join() !== now.map(({ id }) => id).join()) {
    return '做好白模之后，这一段的镜头变过';
  }
  return lengthOf(made) === lengthOf(now)
    ? '做好白模之后，这一段切镜的时间变过'
    : `白模是 ${seconds(lengthOf(made))} 秒，这一段现在是 ${seconds(lengthOf(now))} 秒`;
}

async function readPlace(db: Kysely<Database>, segmentId: string) {
  const place = await db
    .selectFrom('segments')
    .innerJoin('works', 'works.id', 'segments.work_id')
    .select(['segments.work_id as workId', 'works.aspect_ratio as aspectRatio'])
    .where('segments.id', '=', segmentId)
    .where('segments.retired_shots', 'is', null)
    .executeTakeFirst();
  if (!place) throw await whyNoSegment(db, segmentId);
  const rows = await db
    .selectFrom('shots')
    .select(['id', 'number', 'duration_ms as durationMs'])
    .where('segment_id', '=', segmentId)
    .orderBy('position')
    .execute();
  const shots = toPrevizShots(rows).map((shot, index) => ({
    ...shot,
    number: rows[index]?.number ?? 0,
  }));
  return { ...place, shots };
}

export async function readSegmentPreviz(
  db: Kysely<Database>,
  segmentId: string,
): Promise<SegmentPreviz> {
  const { aspectRatio, shots } = await readPlace(db, segmentId);
  const versions = await db
    .selectFrom('previzes')
    .select(['id', 'number', 'created_at', 'shots', 'in_use'])
    .where('segment_id', '=', segmentId)
    .orderBy('number', 'desc')
    .execute();
  const row = await db
    .selectFrom('previzes')
    .selectAll()
    .where('segment_id', '=', segmentId)
    .where('in_use', '=', true)
    .executeTakeFirst();
  return {
    segmentId,
    aspectRatio,
    shots,
    current: row ? toPreviz(row) : null,
    versions: versions.map(toVersion),
    mismatch: row ? describeMismatch(row.shots, shots) : '',
  };
}

export async function findPreviz(db: Kysely<Database>, id: string) {
  const row = await db
    .selectFrom('previzes')
    .innerJoin('works', 'works.id', 'previzes.work_id')
    .selectAll('previzes')
    .select('works.aspect_ratio')
    .where('previzes.id', '=', id)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一版白模，可能太久了，已经清掉');
  return row;
}

/** 主人看过现在用着的这一版，以后不当作草稿清掉。没有白模时什么都不做。 */
export async function markSeen(db: Kysely<Database>, segmentId: string): Promise<void> {
  await db
    .updateTable('previzes')
    .set({ seen: true })
    .where('segment_id', '=', segmentId)
    .where('in_use', '=', true)
    .execute();
}

/** 换成以前的一版，或者去掉。replaces 对不上就不动：刚被别处换过，看到的已经不是现在的。 */
export async function choosePreviz(
  db: Kysely<Database>,
  segmentId: string,
  {
    previzId,
    replaces,
    isOwner,
  }: { previzId: string | null; replaces: string | null; isOwner: boolean },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const now = await lockPreviz(trx, segmentId);
    if (now === previzId) return;
    if (now !== replaces) throw changedElsewhere();
    if (previzId) {
      const found = await trx
        .selectFrom('previzes')
        .select('id')
        .where('id', '=', previzId)
        .where('segment_id', '=', segmentId)
        // 锁住它，后台清草稿时就不会正好把它清掉。
        .forUpdate()
        .executeTakeFirst();
      if (!found) throw new ApiError(404, 'not_found', '这一版已经不在了，没有换');
    }
    // 主人自己换的，换之前和换上的他都看过。
    if (isOwner) await markSeen(trx, segmentId);
    await putInUse(trx, segmentId, previzId);
    if (isOwner) await markSeen(trx, segmentId);
  });
}
const changedElsewhere = () =>
  new ApiError(409, 'version_conflict', '白模刚在别处换过，没有改。请看过现在的再决定');

/** 锁住这一段，返回现在用着的那一版。 */
async function lockPreviz(trx: Transaction<Database>, segmentId: string): Promise<string | null> {
  const segment = await trx
    .selectFrom('segments')
    .select('id')
    .where('id', '=', segmentId)
    .where('retired_shots', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!segment) throw await whyNoSegment(trx, segmentId);
  const row = await trx
    .selectFrom('previzes')
    .select('id')
    .where('segment_id', '=', segmentId)
    .where('in_use', '=', true)
    .executeTakeFirst();
  return row?.id ?? null;
}
async function putInUse(trx: Transaction<Database>, segmentId: string, id: string | null) {
  await trx
    .updateTable('previzes')
    .set({ in_use: false })
    .where('segment_id', '=', segmentId)
    .where('in_use', '=', true)
    .execute();
  if (id) await trx.updateTable('previzes').set({ in_use: true }).where('id', '=', id).execute();
}

/** 跑一遍代码，做成新的一版，马上用上。代码有问题时什么都不存。 */
export async function savePreviz(
  { db, media }: { db: Kysely<Database>; media: MediaStore },
  segmentId: string,
  {
    requestId,
    code,
    replaces,
    signal,
  }: z.output<typeof newPrevizInputSchema> & { signal?: AbortSignal | undefined },
): Promise<SavedPreviz> {
  const findSaved = async () => {
    const saved = await db
      .selectFrom('previzes')
      .select('segment_id')
      .where('request_id', '=', requestId)
      .executeTakeFirst();
    if (!saved) return null;
    if (saved.segment_id === segmentId) return readSegmentPreviz(db, segmentId);
    throw new ApiError(409, 'request_reused', '这个请求已经用过了，请刷新页面再试');
  };
  // 没收到回答又发了一次的，不再做一版。
  const before = await findSaved();
  if (before) return { ...before, notes: [] };

  const { workId, aspectRatio, shots } = await readPlace(db, segmentId);
  const made = await make(code, shots, aspectRatio, signal);
  const people = await recognize(db, workId, made.people);
  const trackId = crypto.randomUUID();
  await media.write(trackId, made.track);
  await db.transaction().execute(async (trx) => {
    if ((await lockPreviz(trx, segmentId)) !== replaces) throw changedElsewhere();
    await trx
      .insertInto('media_files')
      .values({
        id: trackId,
        request_id: crypto.randomUUID(),
        work_id: workId,
        content_type: TRACK_CONTENT_TYPE,
        byte_size: made.track.length,
      })
      .execute();
    await putInUse(trx, segmentId, null);
    await trx
      .insertInto('previzes')
      .values((eb) => ({
        request_id: requestId,
        work_id: workId,
        segment_id: segmentId,
        number: eb(
          eb.fn.coalesce(
            eb
              .selectFrom('previzes')
              .select(({ fn }) => fn.max('number').as('last'))
              .where('segment_id', '=', segmentId),
            eb.lit(0),
          ),
          '+',
          1,
        ),
        code,
        shots: JSON.stringify(shots.map(({ id, startMs, endMs }) => ({ id, startMs, endMs }))),
        people: JSON.stringify(people),
        beats: JSON.stringify(
          made.beats.map(({ time, text }) => ({
            startMs: Math.round(time[0] * 1000),
            endMs: Math.round(time[1] * 1000),
            text,
          })),
        ),
        track_id: trackId,
      }))
      .execute();
  });
  return { ...(await readSegmentPreviz(db, segmentId)), notes: made.notes };
}

async function make(
  code: string,
  shots: readonly (PrevizShot & { number: number })[],
  aspectRatio: AspectRatio,
  signal: AbortSignal | undefined,
): Promise<Made> {
  const total = shots.at(-1)?.endMs ?? 0;
  if (total > MAX_MS) {
    const message = `白模最长 ${MAX_MS / 1000} 秒，这一段有 ${seconds(total)} 秒。请先拆开，或者把镜头改短`;
    throw new ApiError(409, 'not_ready', message);
  }
  const { width, height } = PREVIZ_SIZES[aspectRatio];
  try {
    return await orBusy(
      makePreviz(
        code,
        {
          aspect: width / height,
          shots: shots.map(({ number, startMs, endMs }) => ({
            number,
            start: startMs / 1000,
            end: endMs / 1000,
          })),
        },
        signal,
      ),
    );
  } catch (error) {
    if (error instanceof PrevizCodeError) throw new ApiError(400, 'invalid_input', error.message);
    throw error;
  }
}
/** 排的太多了，请人过一会儿再来。 */
export const orBusy = <T>(work: Promise<T>): Promise<T> =>
  work.catch((error) => {
    if (error instanceof TooBusyError) throw new ApiError(429, 'busy', error.message);
    throw error;
  });

/** 小人的名字是作品里的哪个角色，称呼和别名都认。 */
async function recognize(
  db: Kysely<Database>,
  workId: string,
  people: Made['people'],
): Promise<Previz['people']> {
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'aliases'])
    .where('work_id', '=', workId)
    .execute();
  return people.map(({ name, color }) => {
    const found =
      characters.find((one) => one.name === name) ??
      characters.find(({ aliases }) => aliases.includes(name));
    return { name, color, characterId: found?.id ?? null };
  });
}

/** 没有写看哪几秒时，取几帧。 */
const FRAMES = 12;
/** 一张拼图里取哪几帧。没有写就平均取。 */
export function framesFor(
  times: readonly number[] | undefined,
  durationMs: number,
  side?: Side,
): Shown[] {
  const last = Math.max(0, Math.round((durationMs / 1000) * FPS) - 1);
  const wanted =
    times ??
    Array.from({ length: FRAMES }, (_, index) => ((index + 0.5) / FRAMES) * (durationMs / 1000));
  return wanted.map((time) => ({
    frame: Math.min(last, Math.max(0, Math.round(time * FPS))),
    ...(side ? { side } : {}),
  }));
}
