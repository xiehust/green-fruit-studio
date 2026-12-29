import type { Database } from '@green-fruit/db';
import { composeSheet, createThumbnails, type MediaStore, type SheetRow } from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type Candidate,
  type ContactSheet,
  IMAGE_PURPOSE_LABELS,
  type ImagePurpose,
  REFERENCE_KINDS,
  type ReferenceKind,
  THUMBNAIL_STEP_MS,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { readCandidates } from '../candidates.ts';
import { findShot } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { readImageGeneration } from '../image-generation.ts';
import { quoteVideo } from '../quotes.ts';
import { TABLES } from '../references.ts';
import { readSegment } from '../segments.ts';
import { findReference, idParamsSchema } from './settings.ts';

/** 一张里最多几个候选，再多就看不清了。 */
const CANDIDATES_MAX = 4;
/** 每个视频取几帧。 */
const FRAMES = 4;
const REFERENCES_MAX = 6;
const REFERENCE_HEIGHT = 260;
const FRAME_HEIGHT = 320;
const IMAGE_HEIGHT = 420;

const querySchema = z.strictObject({
  /** 看哪几个候选，逗号分隔。不写就看最新的几个。 */
  jobs: z
    .string()
    .transform((text) => text.split(','))
    .pipe(z.array(z.uuid()).min(1).max(CANDIDATES_MAX, `一次最多看 ${CANDIDATES_MAX} 个候选`))
    .optional(),
});

/** 把定稿和几个候选拼成一张图，给 agent 一眼看完，对照着说哪里不像。只读，不存下来。 */
export function contactSheetRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  const thumbnails = createThumbnails(media);
  const frame = async (id: string, contentType: string, atMs: number, width: 320 | 640) => {
    try {
      return await thumbnails.read(
        { id, contentType: contentType as 'video/mp4' },
        { width, atMs },
        new AbortController().signal,
      );
    } catch (error) {
      app.log.error({ mediaId: id, err: error }, '拼候选的图时，有一张读不出来');
      throw new ApiError(404, 'not_found', '有一个候选的画面读不出来');
    }
  };

  app.get('/api/shots/:id/contact-sheet', async (request): Promise<ContactSheet> => {
    const shot = await findShot(db, idParamsSchema.parse(request.params).id);
    const { jobs } = querySchema.parse(request.query);
    const content = await readSegment(db, shot.segment.id);
    const { candidates } = await readCandidates(db, shot.segment.id, content);
    const chosen = pick(candidates, jobs);
    const { preview } = await quoteVideo(db, runtime, content);
    const pictures = preview.references
      .flatMap(({ kind, characterName, name, images }) =>
        images
          .filter(({ purpose }) => purpose !== 'side' && purpose !== 'other')
          .map(({ id, purpose }) => ({
            id,
            label: `${kind === 'look' ? `${characterName}·` : ''}${name} ${IMAGE_PURPOSE_LABELS[purpose]}`,
          })),
      )
      .slice(0, REFERENCES_MAX);
    const rows: (SheetRow & { label: string })[] = [];
    if (pictures.length > 0) {
      const images = [];
      for (const { id } of pictures) images.push(await frame(id, 'image/png', 0, 320));
      const label = `定稿，从左到右：${pictures.map((one) => one.label).join('、')}`;
      rows.push({ images, height: REFERENCE_HEIGHT, label });
    }
    for (const candidate of chosen) {
      const times = timesOf(candidate, shot.id);
      const { mediaId, contentType } = candidate.result;
      const images = [];
      for (const at of times) images.push(await frame(mediaId, contentType, at, 320));
      const seconds = times.map((at) => `${(at / 1000).toFixed(1)} 秒`).join('、');
      rows.push({
        images,
        height: FRAME_HEIGHT,
        label: `候选 ${candidate.jobId}，从左到右是 ${seconds} 的画面`,
      });
    }
    return toSheet(rows);
  });

  for (const kind of REFERENCE_KINDS) {
    app.get(`/api/${TABLES[kind]}/:id/contact-sheet`, async (request): Promise<ContactSheet> => {
      const reference = await findReference(
        db,
        kind as ReferenceKind,
        idParamsSchema.parse(request.params).id,
      );
      const { jobs } = querySchema.parse(request.query);
      const { candidates } = await readImageGeneration(db, runtime, reference);
      const chosen = pick(candidates, jobs);
      const rows: (SheetRow & { label: string })[] = [];
      if (reference.images.length > 0) {
        const images = [];
        for (const { id } of reference.images) images.push(await frame(id, 'image/png', 0, 320));
        const purposes: ImagePurpose[] = reference.images.map(({ purpose }) => purpose);
        const label = `现在用着的图，从左到右：${purposes.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}`;
        rows.push({ images, height: REFERENCE_HEIGHT, label });
      }
      for (const { image, jobId, target } of chosen) {
        const what = target === 'sheet' ? '一张三视图：正面、侧面、脸部特写' : '一张';
        rows.push({
          images: [await frame(image.id, image.contentType, 0, 640)],
          height: IMAGE_HEIGHT,
          label: `候选 ${jobId}，${what}`,
        });
      }
      return toSheet(rows);
    });
  }
}

function pick<T extends { jobId: string }>(all: readonly T[], ids: string[] | undefined): T[] {
  const chosen = ids
    ? ids.map((id) => {
        const found = all.find(({ jobId }) => jobId === id);
        if (!found) throw new ApiError(404, 'not_found', `没有 ${id} 这个候选`);
        return found;
      })
    : all.slice(0, CANDIDATES_MAX);
  if (chosen.length === 0) throw new ApiError(404, 'not_found', '还没有候选可以看');
  return chosen;
}

/** 这个镜头在视频里的那一截，头尾各让开一点，平均取几帧。 */
function timesOf({ shots, result }: Candidate, shotId: string): number[] {
  const own = shots.find(({ id }) => id === shotId);
  const from = own?.startMs ?? 0;
  const to = Math.min(own?.endMs ?? result.durationMs ?? 0, result.durationMs ?? 0);
  return Array.from({ length: FRAMES }, (_, index) => {
    const at = from + ((to - from) * (index + 0.5)) / FRAMES;
    return Math.floor(at / THUMBNAIL_STEP_MS) * THUMBNAIL_STEP_MS;
  });
}

async function toSheet(rows: readonly (SheetRow & { label: string })[]): Promise<ContactSheet> {
  const image = await composeSheet(rows);
  return {
    contentType: 'image/jpeg',
    base64: image.toString('base64'),
    rows: rows.map(({ label }) => label),
  };
}
