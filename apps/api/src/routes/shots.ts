import type { Database } from '@green-fruit/db';
import { standingSourceOf } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type CastMember,
  DEFAULT_SHOT_DURATION_MS,
  type Line,
  moveInputSchema,
  newShotInputSchema,
  type OpenedSegmentPreview,
  type OpeningUse,
  openingUseSchema,
  type Segment,
  type Shot,
  segmentChangesSchema,
  shotChangesSchema,
  speakingChoiceSchema,
  storedDelivery,
  videoModelChoiceSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql, type Transaction } from 'kysely';
import { createOnce } from '../create-once.ts';
import { violatesForeignKey } from '../database-errors.ts';
import { findShot } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { moveAfter, nextPosition } from '../ordering.ts';
import { quoteVideo } from '../quotes.ts';
import { lockSegments, readShotIds, requireIdle, tidySegments } from '../regroup.ts';
import { findSegment, readSegment, snapshotToFilm } from '../segments.ts';
import { CUT_BY_SONG, requireSeries } from '../song-cut.ts';
import { requireVideoModel } from '../video-models.ts';
import { changedByOthers } from './episodes.ts';
import { idParamsSchema } from './settings.ts';

const NO_LINES = 'MV 里唱的词在歌里，字幕照歌出，镜头里不写台词。要改词，请到“歌”那一步';

/** 镜头、台词和生成段。 */
export function shotRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.post('/api/scenes/:id/shots', async (request, reply): Promise<Shot> => {
    const { id: sceneId } = idParamsSchema.parse(request.params);
    const { requestId } = newShotInputSchema.parse(request.body);
    await requireSeries(db, { scenes: sceneId }, CUT_BY_SONG);
    const findExisting = (from: Kysely<Database>) =>
      from.selectFrom('shots').select('id').where('request_id', '=', requestId).executeTakeFirst();
    const { row, created } = await createOnce(
      '镜头',
      () =>
        db.transaction().execute(async (trx) => {
          await lockSegments(trx, sceneId);
          const position = await nextPosition(trx, 'shots', sceneId);
          // 已经锁住这一场，同一个请求不会同时执行两次。先查，避免白占一个编号。
          if (await findExisting(trx)) return undefined;
          return insertShot(trx, { sceneId, requestId, position });
        }),
      () => findExisting(db),
    );
    if (created) reply.code(201);
    return findShot(db, row.id);
  });

  app.get('/api/shots/:id', async (request): Promise<Shot> => {
    return findShot(db, idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/shots/:id', async (request): Promise<Shot> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, cast, lines, english, ...own } = shotChangesSchema.parse(request.body);
    const { durationMs, cameraMove, cameraPosition, ...fields } = own;
    if (durationMs !== undefined) await requireSeries(db, { shots: id }, CUT_BY_SONG);
    if (lines && lines.length > 0) await requireSeries(db, { shots: id }, NO_LINES);
    const updated = await db
      .transaction()
      .execute(async (trx) => {
        const row = await trx
          .updateTable('shots')
          .set({
            ...fields,
            duration_ms: durationMs,
            camera_move: cameraMove,
            camera_position: cameraPosition,
            english: english && JSON.stringify(english),
            save_id: saveId,
          })
          .set((eb) => ({ version: eb('version', '+', 1) }))
          .where('id', '=', id)
          .where('version', '=', version)
          .returning(['id', 'work_id'])
          .executeTakeFirst();
        if (!row) return false;
        if (cast) await replaceCast(trx, row, cast);
        if (lines) await replaceLines(trx, row, lines);
        return true;
      })
      .catch((error) => {
        // 检查之后、写入之前，角色或造型刚好被删掉了。
        if (!violatesForeignKey(error)) throw error;
        throw new ApiError(400, 'invalid_input', '选择的角色或造型已经不在了，请重新选择');
      });
    const latest = await findShot(db, id);
    if (!updated) throw changedByOthers('这个镜头', latest);
    return latest;
  });

  app.post('/api/shots/:id/move', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    await requireSeries(db, { shots: id }, CUT_BY_SONG);
    await moveAfter(db, 'shots', id, moveInputSchema.parse(request.body).after);
    return reply.code(204).send();
  });

  // 有过生成记录的也可以删。任务、花费和结果都留着，在作品的“生成记录”里看。
  app.delete('/api/shots/:id', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    await requireSeries(db, { shots: id }, CUT_BY_SONG);
    await db.transaction().execute(async (trx) => {
      const shot = await trx
        .selectFrom('shots')
        .select(['segment_id', 'scene_id'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!shot) throw new ApiError(404, 'not_found', '没有这个镜头');
      await lockSegments(trx, shot.scene_id);
      // 等锁的时候可能刚合成一段或拆开，所以锁住之后再看它在哪一段。
      const now = await trx
        .selectFrom('shots')
        .select('segment_id')
        .where('id', '=', id)
        .executeTakeFirst();
      const segmentId = now?.segment_id ?? shot.segment_id;
      const before = await readShotIds(trx, segmentId);
      await requireIdle(trx, segmentId, before);
      const deleted = await trx.deleteFrom('shots').where('id', '=', id).executeTakeFirst();
      if (deleted.numDeletedRows === 0n) throw new ApiError(404, 'not_found', '没有这个镜头');
      // 镜头已经不在了，由所在的场记下这次改动，首页才知道刚才在做哪一集。
      await trx
        .updateTable('scenes')
        .set({ updated_at: sql<Date>`now()` })
        .where('id', '=', shot.scene_id)
        .execute();
      await tidySegments(trx, { segment_id: segmentId, scene_id: shot.scene_id, before });
    });
    return reply.code(204).send();
  });

  app.patch('/api/segments/:id', async (request): Promise<Segment> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, blocking } = segmentChangesSchema.parse(request.body);
    const { numUpdatedRows } = await db
      .updateTable('segments')
      .set({ blocking, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', id)
      .where('version', '=', version)
      .where('retired_shots', 'is', null)
      .executeTakeFirst();
    const latest = await findSegment(db, id);
    if (numUpdatedRows === 0n) throw changedByOthers('开场站位', latest);
    return latest;
  });

  app.post('/api/segments/:id/video-model', async (request): Promise<Segment> => {
    const { id } = idParamsSchema.parse(request.params);
    const { videoModel, replaces } = videoModelChoiceSchema.parse(request.body);
    if (videoModel) await requireVideoModel(db, runtime, videoModel);
    const { numUpdatedRows } = await db
      .updateTable('segments')
      // 人选的，拆开时以它为准。
      .set({ video_model: videoModel, model_from_merge: false })
      .where('id', '=', id)
      .where('retired_shots', 'is', null)
      // 重复的请求，或者别处已经选了同一个，也算成功。
      .where((eb) =>
        eb.or([
          eb('video_model', 'is not distinct from', replaces),
          eb('video_model', 'is not distinct from', videoModel),
        ]),
      )
      .executeTakeFirst();
    const latest = await findSegment(db, id);
    if (numUpdatedRows === 0n) {
      const message = '视频模型刚在别处换过，没有更换。请看过现在选的再决定';
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return latest;
  });

  app.post('/api/segments/:id/speaking', async (request): Promise<Segment> => {
    const { id } = idParamsSchema.parse(request.params);
    const { speaking, replaces } = speakingChoiceSchema.parse(request.body);
    const { numUpdatedRows } = await db
      .updateTable('segments')
      .set({ speaking })
      .where('id', '=', id)
      .where('retired_shots', 'is', null)
      .where((eb) =>
        eb.or([
          eb('speaking', 'is not distinct from', replaces),
          eb('speaking', 'is not distinct from', speaking),
        ]),
      )
      .executeTakeFirst();
    const latest = await findSegment(db, id);
    if (numUpdatedRows === 0n) {
      const message = '拍的方式刚在别处换过，没有更换。请看过现在选的再决定';
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return latest;
  });

  // 和选视频模型一样，不改 version：拍的方式不是镜头的内容。
  app.post('/api/shots/:id/opening-use', async (request): Promise<OpeningUse> => {
    const { id } = idParamsSchema.parse(request.params);
    const { replaces, ...wanted } = openingUseSchema.parse(request.body);
    const { numUpdatedRows } = await db
      .updateTable('shots')
      .set({ from_opening: wanted.fromOpening, opening_plate: wanted.withPlate })
      .where('id', '=', id)
      .where((eb) =>
        eb.or(
          [replaces, wanted].map(({ fromOpening, withPlate }) =>
            eb.and([
              eb('from_opening', '=', fromOpening),
              eb('opening_plate', 'is not distinct from', withPlate),
            ]),
          ),
        ),
      )
      .executeTakeFirst();
    const latest = await db
      .selectFrom('shots')
      .select(['from_opening as fromOpening', 'opening_plate as withPlate'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!latest) throw new ApiError(404, 'not_found', '没有这个镜头');
    if (numUpdatedRows === 0n) {
      const message = '怎么用开场图刚在别处改过，没有更换。请看过现在选的再决定';
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return latest;
  });

  app.get('/api/segments/:id/preview', async (request): Promise<OpenedSegmentPreview> => {
    const { id } = idParamsSchema.parse(request.params);
    // agent 平常不用开场图，还差什么照老办法说。
    const options = { withoutOpenings: request.agent !== null };
    const content = await readSegment(db, id, options);
    const { preview } = await quoteVideo(db, runtime, content);
    return { ...preview, standing: standingSourceOf(content.videoModel, snapshotToFilm(content)) };
  });
}

async function insertShot(
  trx: Transaction<Database>,
  { sceneId, requestId, position }: { sceneId: string; requestId: string; position: number },
) {
  const { work_id } = await trx
    .selectFrom('scenes')
    .select('work_id')
    .where('id', '=', sceneId)
    .executeTakeFirstOrThrow();
  const { last_shot_number } = await trx
    .updateTable('works')
    .set((eb) => ({ last_shot_number: eb('last_shot_number', '+', 1) }))
    .where('id', '=', work_id)
    .returning('last_shot_number')
    .executeTakeFirstOrThrow();
  const segment = await trx
    .insertInto('segments')
    .values({ work_id, scene_id: sceneId, save_id: requestId })
    .returning('id')
    .executeTakeFirstOrThrow();
  return trx
    .insertInto('shots')
    .values({
      request_id: requestId,
      save_id: requestId,
      work_id,
      scene_id: sceneId,
      segment_id: segment.id,
      number: last_shot_number,
      position,
      duration_ms: DEFAULT_SHOT_DURATION_MS,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

interface ShotRow {
  id: string;
  work_id: string;
}

async function replaceCast(trx: Transaction<Database>, shot: ShotRow, cast: CastMember[]) {
  const before = await trx
    .deleteFrom('shot_cast')
    .where('shot_id', '=', shot.id)
    .returning('look_id')
    .execute();
  if (cast.length === 0) return;

  const looks = await trx
    .selectFrom('looks')
    .innerJoin('characters', 'characters.id', 'looks.character_id')
    .select([
      'looks.id',
      'looks.character_id',
      'looks.name',
      'looks.disabled_at',
      'characters.name as character_name',
      'characters.disabled_at as character_disabled_at',
    ])
    .where('looks.work_id', '=', shot.work_id)
    .where(
      'looks.id',
      'in',
      cast.map((member) => member.lookId),
    )
    .execute();
  for (const { characterId, lookId } of cast) {
    const look = looks.find((one) => one.id === lookId && one.character_id === characterId);
    if (!look) throw new ApiError(400, 'invalid_input', '选择的角色或造型已经不在了，请重新选择');
    // 停用前就在用的可以留着，停用后不能新加。
    const isNew = !before.some((one) => one.look_id === lookId);
    if (isNew && (look.disabled_at || look.character_disabled_at)) {
      const name = `${look.character_name}·${look.name}`;
      throw new ApiError(409, 'disabled', `造型“${name}”已停用，请先恢复或换一个`);
    }
  }
  await trx
    .insertInto('shot_cast')
    .values(
      cast.map(({ characterId, lookId }, index) => ({
        shot_id: shot.id,
        work_id: shot.work_id,
        character_id: characterId,
        look_id: lookId,
        position: index + 1,
      })),
    )
    .execute();
}

/** 台词按编号更新，编号不变的仍是同一句，指向它的配音不会断开。 */
async function replaceLines(trx: Transaction<Database>, shot: ShotRow, lines: Line[]) {
  const ids = lines.map((line) => line.id);
  await trx
    .deleteFrom('lines')
    .where('shot_id', '=', shot.id)
    .$if(ids.length > 0, (query) => query.where('id', 'not in', ids))
    .execute();
  if (lines.length === 0) return;

  const speakers = [...new Set(lines.map((line) => line.characterId))];
  const known = await trx
    .selectFrom('characters')
    .select('id')
    .where('work_id', '=', shot.work_id)
    .where('id', 'in', speakers)
    .execute();
  if (known.length !== speakers.length) {
    throw new ApiError(400, 'invalid_input', '说话的角色已经不在了，请重新选择');
  }
  const written = await trx
    .insertInto('lines')
    .values(
      lines.map(({ id, characterId, pauseMs, delivery, ...line }, index) => ({
        ...line,
        id,
        work_id: shot.work_id,
        shot_id: shot.id,
        character_id: characterId,
        pause_ms: pauseMs,
        delivery: JSON.stringify(storedDelivery(delivery)),
        position: index + 1,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .column('id')
        .doUpdateSet((eb) => ({
          character_id: eb.ref('excluded.character_id'),
          position: eb.ref('excluded.position'),
          text: eb.ref('excluded.text'),
          tone: eb.ref('excluded.tone'),
          offscreen: eb.ref('excluded.offscreen'),
          pause_ms: eb.ref('excluded.pause_ms'),
          delivery: eb.ref('excluded.delivery'),
        }))
        // 编号由界面生成，不能借它改到别的镜头的台词。
        .whereRef('lines.shot_id', '=', 'excluded.shot_id'),
    )
    .returning('id')
    .execute();
  if (written.length !== lines.length) {
    throw new ApiError(400, 'invalid_input', '台词的编号已被别的镜头使用');
  }
}
