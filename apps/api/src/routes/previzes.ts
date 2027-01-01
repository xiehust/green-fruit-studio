import type { Database } from '@green-fruit/db';
import { composeSheet, type MediaStore, type SheetTile } from '@green-fruit/media';
import { FPS } from '@green-fruit/previz';
import { drawSheet } from '@green-fruit/previz/node';
import {
  type ContactSheet,
  newPrevizInputSchema,
  PREVIZ_FRAMES_MAX,
  PREVIZ_SIDES,
  PREVIZ_SIZES,
  previzChoiceSchema,
  type SavedPreviz,
  type SegmentPreviz,
  toFileName,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { ApiError } from '../errors.ts';
import {
  choosePreviz,
  findPreviz,
  framesFor,
  markSeen,
  orBusy,
  readSegmentPreviz,
  savePreviz,
} from '../previzes.ts';
import { sendMedia } from './media.ts';
import { idParamsSchema } from './settings.ts';

const sheetQuerySchema = z.strictObject({
  /** 看哪几秒，逗号分隔。不写就平均取。 */
  times: z
    .string()
    .transform((text) => text.split(',').map(Number))
    .pipe(z.array(z.number().min(0).max(60)).min(1).max(PREVIZ_FRAMES_MAX))
    .optional(),
  /** 从外面的哪一边看。不写就是镜头里看到的。 */
  side: z.enum(PREVIZ_SIDES).optional(),
});
/** 一行放几张，每张多高。 */
const COLUMNS = 4;
const TILE_SIDE = 448;

/** 白模：看、存一版、换和去掉。做法见 ADR 0028。 */
export function previzRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  app.get('/api/segments/:id/previz', async (request): Promise<SegmentPreviz> => {
    return readSegmentPreviz(db, idParamsSchema.parse(request.params).id);
  });

  app.post('/api/segments/:id/previz', async (request): Promise<SavedPreviz> => {
    const { id } = idParamsSchema.parse(request.params);
    return savePreviz({ db, media }, id, {
      ...newPrevizInputSchema.parse(request.body),
      signal: request.stopSignal,
    });
  });

  app.post('/api/segments/:id/previz/choice', async (request): Promise<SegmentPreviz> => {
    const { id } = idParamsSchema.parse(request.params);
    const isOwner = request.agent === null;
    await choosePreviz(db, id, { ...previzChoiceSchema.parse(request.body), isOwner });
    return readSegmentPreviz(db, id);
  });

  /** agent 带主人来看现在的这一版。 */
  app.post('/api/segments/:id/previz/seen', async (request, reply) => {
    await markSeen(db, idParamsSchema.parse(request.params).id);
    return reply.code(204).send();
  });

  /** 拼成一张图给 agent 看。和网页上的是同一份画法。 */
  app.get('/api/previzes/:id/contact-sheet', async (request): Promise<ContactSheet> => {
    const { times, side } = sheetQuerySchema.parse(request.query);
    const previz = await findPreviz(db, idParamsSchema.parse(request.params).id);
    const track = await readWhole(media, previz.track_id);
    // 从外面看的总是横的，和网页上一样，才放得下。
    const { width, height } = PREVIZ_SIZES[side ? '16:9' : previz.aspect_ratio];
    const scale = TILE_SIDE / Math.max(width, height);
    const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
    const frames = framesFor(times, previz.shots.at(-1)?.endMs ?? 0, side);
    const drawn = await orBusy(drawSheet(track, size, frames, request.stopSignal));
    const tiles = drawn.map((data, index): SheetTile => {
      const at = (frames[index]?.frame ?? 0) / FPS;
      return { image: { data, ...size }, label: `${at.toFixed(1)} 秒` };
    });
    const rows = Array.from({ length: Math.ceil(tiles.length / COLUMNS) }, (_, index) => ({
      tiles: tiles.slice(index * COLUMNS, (index + 1) * COLUMNS),
      height: size.height,
    }));
    const image = await composeSheet(rows);
    return {
      contentType: 'image/jpeg',
      base64: image.toString('base64'),
      rows: rows.map((_, index) =>
        frames
          .slice(index * COLUMNS, (index + 1) * COLUMNS)
          .map(({ frame }) => (frame / FPS).toFixed(1))
          .join('、'),
      ),
      notes: [],
    };
  });

  app.get('/api/previzes/:id/video', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const previz = await findPreviz(db, id);
    if (!previz.video_id) {
      const why =
        previz.problem ||
        (previz.in_use
          ? '视频还在画，等十几秒再下载'
          : '只画正在用的那一版的视频，这一版还没有画过，换回它再下载');
      throw new ApiError(409, 'not_ready', why);
    }
    const file = await db
      .selectFrom('media_files')
      .select(['id', 'byte_size'])
      .where('id', '=', previz.video_id)
      .executeTakeFirstOrThrow();
    const place = await db
      .selectFrom('shots')
      .select('number')
      .where('segment_id', '=', previz.segment_id)
      .orderBy('position')
      .execute();
    const name = `白模 镜头 ${place.map(({ number }) => number).join('、')} 第 ${previz.number} 版`;
    return sendMedia(request, reply, media, {
      id: file.id,
      contentType: 'video/mp4',
      byteSize: file.byte_size,
      saveAs: `${toFileName(name)}.mp4`,
    });
  });
}

async function readWhole(media: MediaStore, id: string): Promise<Buffer> {
  const content = await media.read(id);
  if (!content) throw new ApiError(404, 'not_found', '这一版白模的文件在服务器上找不到了');
  return Buffer.concat(await content.toArray());
}
