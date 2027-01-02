import type { Database } from '@green-fruit/db';
import { type Regrouped, type RegroupPreview, regroupSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';
import { previewRegroup, regroup } from '../regroup.ts';
import { requireSeries } from '../song-cut.ts';

/** 几个镜头合成一个生成段，或者拆开。都不花钱。 */
export function regroupRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  // 要传的内容多，所以用 POST，但只读不写。
  app.post('/api/segments/regroup/preview', async (request): Promise<RegroupPreview> => {
    const input = regroupSchema.parse(request.body);
    return readConsistently(db, (snapshot) => previewRegroup(snapshot, input));
  });

  app.post('/api/segments/regroup', async (request): Promise<Regrouped> => {
    const input = regroupSchema.parse(request.body);
    await requireSeries(
      db,
      { segments: input.segments[0] ?? '' },
      'MV 的镜头一个一个拍，不合成一段。要合起来变成一个长镜头，请在“照歌切”里合',
    );
    if (request.agent) {
      const { turnsReal } = await previewRegroup(db, input);
      if (turnsReal.length > 0) {
        const message = `${turnsReal.join('；')}。请主人在网页上决定`;
        throw new ApiError(403, 'forbidden', message);
      }
    }
    return regroup(db, input);
  });
}
