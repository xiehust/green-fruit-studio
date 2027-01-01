import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { dismissalSchema, type Home, homeQuerySchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { dismissReminders, readHome } from '../home.ts';

/** 首页。和别的接口一样，要先登录。 */
export function homeRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/home', async (request): Promise<Home> => {
    const { monthStart } = homeQuerySchema.parse(request.query);
    const options = { withoutOpenings: request.agent !== null };
    return readConsistently(db, (snapshot) =>
      readHome(snapshot, runtime, new Date(monthStart), options),
    );
  });

  app.post('/api/home/dismissals', async (request, reply) => {
    await dismissReminders(db, dismissalSchema.parse(request.body), currentUser(request).id);
    return reply.code(204).send();
  });
}
