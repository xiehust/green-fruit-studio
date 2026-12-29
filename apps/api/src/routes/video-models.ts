import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type VideoDefault,
  type VideoModelOption,
  videoDefaultChangesSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { ApiError } from '../errors.ts';
import { readVideoDefault, readVideoModels, requireVideoModel } from '../video-models.ts';

/** 能选哪些视频模型，以及新作品默认用哪个。 */
export function videoModelRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  // 登录的人都能看，里面没有密钥的内容。
  app.get('/api/video-models', async (): Promise<VideoModelOption[]> => {
    return readVideoModels(db, runtime);
  });
  // 只影响以后新建和导入的作品。选了真实的也不会马上花钱，每部作品第一次生成之前仍会先问。
  app.patch(
    '/api/video-default',
    { config: { adminOnly: true } },
    async (request): Promise<VideoDefault> => {
      const { version, saveId, ...changes } = videoDefaultChangesSchema.parse(request.body);
      if (changes.videoModel) await requireVideoModel(db, runtime, changes.videoModel);
      const { numUpdatedRows } = await db
        .updateTable('video_default')
        .set({ video_model: changes.videoModel, video_mode: changes.videoMode, save_id: saveId })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('version', '=', version)
        .executeTakeFirst();
      const latest = await readVideoDefault(db);
      if (numUpdatedRows > 0n) return latest;
      const message = '新作品的默认视频模型刚被别人改过，你的修改还没有保存';
      throw new ApiError(409, 'version_conflict', message, { latest });
    },
  );
}
