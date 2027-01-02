import type { Database } from '@green-fruit/db';
import { composeSheet, type SheetTile } from '@green-fruit/media';
import { drawStills } from '@green-fruit/previz/node';
import {
  type ContactSheet,
  PREVIZ_FRAMES_MAX,
  PREVIZ_SIZES,
  type SavedStage,
  type SegmentStanding,
  type Stage,
  stageChangesSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { orBusy } from '../previzes.ts';
import { readStage, saveStage, stillsOf } from '../scene-stages.ts';
import { readStandings } from '../standings.ts';
import { idParamsSchema } from './settings.ts';

const sheetQuerySchema = z.strictObject({
  /** 从第几个镜头开始画，从 0 数。一张拼图放不下时接着要。 */
  from: z.coerce.number().int().min(0).max(1000).default(0),
});
const COLUMNS = 4;
const TILE_SIDE = 448;

/** 舞台：看、存，拼成一张图给 agent 看。都不花钱。做法见 ADR 0033。 */
export function stageRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/scenes/:id/stage', async (request): Promise<Stage> => {
    return readStage(db, idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/scenes/:id/stage', async (request): Promise<SavedStage> => {
    const { id } = idParamsSchema.parse(request.params);
    return saveStage(db, id, stageChangesSchema.parse(request.body));
  });

  /** 现在拍的话，各段的站位靠什么告诉模型。和舞台分开读：换模型、选开场图都会变，舞台的版本不变。 */
  app.get('/api/scenes/:id/stage/standing', async (request): Promise<SegmentStanding[]> => {
    return readStandings(db, idParamsSchema.parse(request.params).id);
  });

  /** rows 是每一行各是哪几个镜头，写的是镜头的编号。 */
  app.get('/api/scenes/:id/stage/contact-sheet', async (request): Promise<ContactSheet> => {
    const { from } = sheetQuerySchema.parse(request.query);
    const stage = await readStage(db, idParamsSchema.parse(request.params).id);
    const shots = stage.shots.slice(from, from + PREVIZ_FRAMES_MAX);
    const { width, height } = PREVIZ_SIZES[stage.aspectRatio];
    const scale = TILE_SIDE / Math.max(width, height);
    const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
    const drawn = await orBusy(drawStills(stillsOf(stage, shots), size, request.stopSignal));
    const numbers = stage.infos.slice(from, from + PREVIZ_FRAMES_MAX).map(({ number }) => number);
    const tiles = drawn.map(
      (data, index): SheetTile => ({
        image: { data, ...size },
        label: `镜头 ${numbers[index]}`,
      }),
    );
    const rows = Array.from({ length: Math.ceil(tiles.length / COLUMNS) }, (_, index) => ({
      tiles: tiles.slice(index * COLUMNS, (index + 1) * COLUMNS),
      height: size.height,
    }));
    const image = await composeSheet(rows);
    return {
      contentType: 'image/jpeg',
      base64: image.toString('base64'),
      rows: rows.map((_, index) =>
        numbers.slice(index * COLUMNS, (index + 1) * COLUMNS).join('、'),
      ),
      notes: [],
    };
  });
}
