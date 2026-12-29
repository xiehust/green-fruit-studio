import type { Database } from '@green-fruit/db';
import { type Home, homeQuerySchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readConsistently } from '../consistent-read.ts';
import { readHome } from '../home.ts';

/** 首页。和别的接口一样，要先登录。 */
export function homeRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/home', async (request): Promise<Home> => {
    const { monthStart } = homeQuerySchema.parse(request.query);
    return readConsistently(db, (snapshot) => readHome(snapshot, new Date(monthStart)));
  });
}
