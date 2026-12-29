import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import type { EpisodeTimeline } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readEpisodeTimeline } from '../timeline.ts';
import { idParamsSchema } from './settings.ts';

/** 整集预演。只读取，不花钱。 */
export function timelineRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/episodes/:id/timeline', async (request): Promise<EpisodeTimeline> => {
    return readEpisodeTimeline(db, runtime, idParamsSchema.parse(request.params).id);
  });
}
