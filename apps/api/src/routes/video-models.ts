import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import type { VideoModelOption } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readVideoModels } from '../video-models.ts';

/** 能选哪些视频模型。登录的人都能看，里面没有密钥的内容。 */
export function videoModelRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/video-models', async (): Promise<VideoModelOption[]> => {
    return readVideoModels(db, runtime);
  });
}
