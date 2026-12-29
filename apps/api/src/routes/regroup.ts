import type { Database } from '@green-fruit/db';
import { type Regrouped, type RegroupPreview, regroupSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readConsistently } from '../consistent-read.ts';
import { previewRegroup, regroup } from '../regroup.ts';

/** 几个镜头合成一个生成段，或者拆开。都不花钱。 */
export function regroupRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  // 要传的内容多，所以用 POST，但只读不写。
  app.post('/api/segments/regroup/preview', async (request): Promise<RegroupPreview> => {
    const input = regroupSchema.parse(request.body);
    return readConsistently(db, (snapshot) => previewRegroup(snapshot, input));
  });

  app.post('/api/segments/regroup', async (request): Promise<Regrouped> => {
    return regroup(db, regroupSchema.parse(request.body));
  });
}
