import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import type { EpisodeCanvas, EpisodeJobs } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readCanvas, readEpisodeJobs } from '../canvas.ts';
import { idParamsSchema } from './settings.ts';

/** 一集的画布，以及正在进行的任务。都只能看，改动走各自的接口。 */
export function canvasRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/episodes/:id/canvas', async (request): Promise<EpisodeCanvas> => {
    return readCanvas(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.get('/api/episodes/:id/jobs', async (request): Promise<EpisodeJobs> => {
    return readEpisodeJobs(db, idParamsSchema.parse(request.params).id);
  });
}
