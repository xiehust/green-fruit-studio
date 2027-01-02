import type { Database } from '@green-fruit/db';
import {
  type Episode,
  episodeChangesSchema,
  moveInputSchema,
  newEpisodeInputSchema,
  newSceneInputSchema,
  type Scene,
  type ScenePlace,
  sceneChangesSchema,
  type WorkEpisodes,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { createOnce } from '../create-once.ts';
import { violatesForeignKey } from '../database-errors.ts';
import { findEpisode, findScene, readWorkEpisodes } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { moveAfter, nextPosition } from '../ordering.ts';
import { CUT_BY_SONG, requireSeries } from '../song-cut.ts';
import { findReference, findWork, idParamsSchema } from './settings.ts';

const ONE_EPISODE = '一支 MV 就是一首歌，不分集。要给同一首歌再拍一版，请另建一部';

/** 集和场的查看、新建、修改、调序和删除。 */
export function episodeRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/works/:id/episodes', async (request): Promise<WorkEpisodes> => {
    return readWorkEpisodes(db, await findWork(db, idParamsSchema.parse(request.params).id));
  });

  app.post('/api/works/:id/episodes', async (request, reply): Promise<Episode> => {
    const work = await findWork(db, idParamsSchema.parse(request.params).id);
    const { requestId, title } = newEpisodeInputSchema.parse(request.body);
    await requireSeries(db, { works: work.id }, ONE_EPISODE);
    const { row, created } = await createOnce(
      '集',
      () =>
        db.transaction().execute(async (trx) =>
          trx
            .insertInto('episodes')
            .values({
              request_id: requestId,
              save_id: requestId,
              work_id: work.id,
              position: await nextPosition(trx, 'episodes', work.id),
              title,
            })
            .onConflict((conflict) => conflict.column('request_id').doNothing())
            .returning('id')
            .executeTakeFirst(),
        ),
      () =>
        db
          .selectFrom('episodes')
          .select('id')
          .where('request_id', '=', requestId)
          .executeTakeFirst(),
    );
    if (created) reply.code(201);
    return findEpisode(db, row.id);
  });

  app.post('/api/episodes/:id/scenes', async (request, reply): Promise<Scene> => {
    const episode = await findEpisode(db, idParamsSchema.parse(request.params).id);
    const { requestId, locationId, time } = newSceneInputSchema.parse(request.body);
    await requireSeries(db, { works: episode.work.id }, CUT_BY_SONG);
    const findExisting = (from: Kysely<Database>) =>
      from.selectFrom('scenes').select('id').where('request_id', '=', requestId).executeTakeFirst();
    const { row, created } = await createOnce(
      '场',
      () =>
        db.transaction().execute(async (trx) => {
          // 重试时地点可能已经停用，先看是不是建过了。
          if (await findExisting(trx)) return undefined;
          await requireUsableLocation(trx, episode.work.id, locationId);
          return trx
            .insertInto('scenes')
            .values({
              request_id: requestId,
              save_id: requestId,
              work_id: episode.work.id,
              episode_id: episode.id,
              location_id: locationId,
              position: await nextPosition(trx, 'scenes', episode.id),
              time,
            })
            .onConflict((conflict) => conflict.column('request_id').doNothing())
            .returning('id')
            .executeTakeFirst()
            .catch(locationGone);
        }),
      () => findExisting(db),
    );
    if (created) reply.code(201);
    return findScene(db, row.id);
  });

  app.get('/api/episodes/:id', async (request): Promise<Episode> => {
    return findEpisode(db, idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/episodes/:id', async (request): Promise<Episode> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, title } = episodeChangesSchema.parse(request.body);
    const { numUpdatedRows } = await db
      .updateTable('episodes')
      .set({ title, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', id)
      .where('version', '=', version)
      .executeTakeFirst();
    const latest = await findEpisode(db, id);
    if (numUpdatedRows === 0n) throw changedByOthers('这一集', latest);
    return latest;
  });

  /** 只知道是哪一场时找到它在哪里，给以前的链接用。 */
  app.get('/api/scenes/:id/place', async (request): Promise<ScenePlace> => {
    const { id } = idParamsSchema.parse(request.params);
    const scene = await db
      .selectFrom('scenes')
      .leftJoin('shots', 'shots.scene_id', 'scenes.id')
      .select(['scenes.episode_id as episodeId', 'shots.id as shotId'])
      .where('scenes.id', '=', id)
      .orderBy('shots.position')
      .limit(1)
      .executeTakeFirst();
    if (!scene) throw new ApiError(404, 'not_found', '没有这一场');
    return scene;
  });

  app.patch('/api/scenes/:id', async (request): Promise<Scene> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, locationId, time } = sceneChangesSchema.parse(request.body);
    const updated = await db.transaction().execute(async (trx) => {
      const before = await trx
        .selectFrom('scenes')
        .select(['work_id', 'location_id'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (before && locationId && locationId !== before.location_id) {
        await requireUsableLocation(trx, before.work_id, locationId);
      }
      const { numUpdatedRows } = await trx
        .updateTable('scenes')
        .set({ location_id: locationId, time, save_id: saveId })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('id', '=', id)
        .where('version', '=', version)
        .executeTakeFirst()
        .catch(locationGone);
      return numUpdatedRows > 0n;
    });
    const latest = await findScene(db, id);
    if (!updated) throw changedByOthers('这一场', latest);
    return latest;
  });

  for (const [table, label, child] of [
    ['episodes', '这一集', '场'],
    ['scenes', '这一场', '镜头'],
  ] as const) {
    app.post(`/api/${table}/:id/move`, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      await requireSeries(db, { [table]: id }, table === 'episodes' ? ONE_EPISODE : CUT_BY_SONG);
      await moveAfter(db, table, id, moveInputSchema.parse(request.body).after);
      return reply.code(204).send();
    });

    app.delete(`/api/${table}/:id`, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      await requireSeries(db, { [table]: id }, table === 'episodes' ? ONE_EPISODE : CUT_BY_SONG);
      const { numDeletedRows } = await db
        .deleteFrom(table)
        .where('id', '=', id)
        .executeTakeFirst()
        .catch((error) => {
          if (!violatesForeignKey(error)) throw error;
          throw new ApiError(409, 'not_empty', `${label}里还有${child}，请先删除它们`);
        });
      if (numDeletedRows === 0n) throw new ApiError(404, 'not_found', `没有${label}`);
      return reply.code(204).send();
    });
  }
}

export const changedByOthers = (what: string, latest: object) =>
  new ApiError(409, 'version_conflict', `${what}刚被别人改过，你的修改还没有保存`, { latest });

/** 只能用同一部作品里没有停用的地点。没有定稿也可以先用，生成视频前再检查。 */
async function requireUsableLocation(db: Kysely<Database>, workId: string, locationId: string) {
  const location = await findReference(db, 'location', locationId);
  if (location.work.id !== workId) throw noLocation();
  if (location.disabledAt) {
    throw new ApiError(409, 'disabled', `地点“${location.name}”已停用，请先恢复或换一个`);
  }
}

const noLocation = () => new ApiError(404, 'not_found', '没有这个地点');

/** 检查之后、写入之前，地点刚好被删掉了。 */
function locationGone(error: unknown): never {
  throw violatesForeignKey(error) ? noLocation() : error;
}
