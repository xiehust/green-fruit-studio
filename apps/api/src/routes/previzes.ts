import type { Database } from '@green-fruit/db';
import { composeSheet, type MediaStore, type RawImage } from '@green-fruit/media';
import { FPS } from '@green-fruit/previz';
import { drawFrames } from '@green-fruit/previz/node';
import {
  type ContactSheet,
  newPrevizInputSchema,
  PREVIZ_FRAMES_MAX,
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
import { choosePreviz, findPreviz, framesFor, readSegmentPreviz, savePreviz } from '../previzes.ts';
import { sendMedia } from './media.ts';
import { idParamsSchema } from './settings.ts';

const sheetQuerySchema = z.strictObject({
  /** 看哪几秒，逗号分隔。不写就平均取。 */
  times: z
    .string()
    .transform((text) => text.split(',').map(Number))
    .pipe(z.array(z.number().min(0).max(60)).min(1).max(PREVIZ_FRAMES_MAX))
    .optional(),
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
    return savePreviz({ db, media }, id, newPrevizInputSchema.parse(request.body));
  });

  app.post('/api/segments/:id/previz/choice', async (request): Promise<SegmentPreviz> => {
    const { id } = idParamsSchema.parse(request.params);
    await choosePreviz(db, id, previzChoiceSchema.parse(request.body));
    return readSegmentPreviz(db, id);
  });

  /** 拼成一张图给 agent 看。和网页上的是同一份画法。 */
  app.get('/api/previzes/:id/contact-sheet', async (request): Promise<ContactSheet> => {
    const { times } = sheetQuerySchema.parse(request.query);
    const previz = await findPreviz(db, idParamsSchema.parse(request.params).id);
    const track = await readWhole(media, previz.track_id);
    const { width, height } = PREVIZ_SIZES[previz.aspect_ratio];
    const scale = TILE_SIDE / Math.max(width, height);
    const size = { width: Math.round(width * scale), height: Math.round(height * scale) };
    const frames = framesFor(times, previz.shots.at(-1)?.endMs ?? 0);
    const images: RawImage[] = [];
    for await (const pixels of drawFrames(track, size, frames, 1)) {
      images.push({ data: pixels, ...size });
    }
    const rows = Array.from({ length: Math.ceil(images.length / COLUMNS) }, (_, index) => ({
      images: images.slice(index * COLUMNS, (index + 1) * COLUMNS),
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
      const why = previz.problem || '视频还在画，等十几秒再下载';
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
