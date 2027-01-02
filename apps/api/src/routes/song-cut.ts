import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type SongCut,
  type SongCutSaved,
  songChoiceSchema,
  songCutInputSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { ApiError } from '../errors.ts';
import { chooseSong, readSongCut, writeSongCut } from '../song-cut.ts';
import { idParamsSchema } from './settings.ts';

/** 一支 MV 照歌切，和它用哪首歌，见 ADR 0039。都不花钱。 */
export function songCutRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/episodes/:id/song-cut', async (request): Promise<SongCut> => {
    return readSongCut(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.post('/api/episodes/:id/song-cut', async (request): Promise<SongCutSaved> => {
    const { id } = idParamsSchema.parse(request.params);
    const before = await writeSongCut(db, id, songCutInputSchema.parse(request.body));
    const latest = await readSongCut(db, runtime, id);
    if (!before) {
      const message = '切点刚在别处改过，这一次没有改。现在看到的是最新的';
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return { ...latest, before };
  });

  app.post('/api/episodes/:id/song', async (request): Promise<SongCutSaved> => {
    const { id } = idParamsSchema.parse(request.params);
    const before = await chooseSong(db, id, songChoiceSchema.parse(request.body));
    return { ...(await readSongCut(db, runtime, id)), before };
  });
}
