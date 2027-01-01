import type { Database } from '@green-fruit/db';
import {
  composeSheet,
  createThumbnails,
  type MediaStore,
  type SheetRow,
  type SheetTile,
} from '@green-fruit/media';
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
import { numbered } from '../candidate-numbers.ts';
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
  /** 看哪几个候选，写网页上的编号，逗号分隔。不写就看最新的几个。 */
  numbers: z
    .string()
    .transform((text) => text.split(',').map(Number))
    .pipe(
      z.array(z.int().positive()).min(1).max(CANDIDATES_MAX, `一次最多看 ${CANDIDATES_MAX} 个候选`),
    )
    .optional(),
});

/** 把定稿和几个候选拼成一张图，给 agent 一眼看完，对照着说哪里不像。只读，不存下来。 */
export function contactSheetRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  const thumbnails = createThumbnails(media);
  /** 读不出来的是 null，例如文件坏了。 */
  const frame = async (id: string, contentType: string, atMs: number, width: 320 | 640) => {
    try {
      return await thumbnails.read(
        { id, contentType: contentType as 'video/mp4' },
        { width, atMs },
        new AbortController().signal,
      );
    } catch (error) {
      app.log.error({ mediaId: id, err: error }, '拼候选的图时，有一张读不出来');
      return null;
    }
  };

  app.get('/api/shots/:id/contact-sheet', async (request): Promise<ContactSheet> => {
    const shot = await findShot(db, idParamsSchema.parse(request.params).id);
    const { numbers } = querySchema.parse(request.query);
    const content = await readSegment(db, shot.segment.id);
    const { candidates } = await readCandidates(db, shot.segment.id, content);
    const { chosen, notes } = pick(candidates, numbers);
    const { preview } = await quoteVideo(db, runtime, content);
    const pictures = preview.references
      .flatMap(({ kind, characterName, name, images }) =>
        images
          .filter(({ purpose }) => purpose !== 'side' && purpose !== 'other')
          .map(({ id, purpose }) => ({
            id,
            label: `${kind === 'look' ? `${characterName}·` : ''}${name} ${IMAGE_PURPOSE_LABELS[purpose]}`,
            tag: `定稿·${(kind === 'look' ? characterName : name)?.slice(0, 6) ?? ''} ${IMAGE_PURPOSE_LABELS[purpose]}`,
          })),
      )
      .slice(0, REFERENCES_MAX);
    const rows: Row[] = [];
    const references = await readRow(
      pictures.map(({ id, tag }) => ({
        label: tag,
        read: () => frame(id, 'image/png', 0, 320),
      })),
    );
    if (references) {
      const label = `定稿，从左到右：${pictures.map((one) => one.label).join('、')}`;
      rows.push({ tiles: references, height: REFERENCE_HEIGHT, label });
    } else if (pictures.length > 0) notes.push('定稿的图读不出来，没有放进来');
    for (const [number, candidate] of chosen) {
      // 说明里有台词的原文，不能放进给 agent 的文字里，所以只说去哪里看。
      if (candidate.soundNotes.length > 0) {
        notes.push(`候选 ${number} 的声音有要留意的，例如话没有说完，见 read_shot 里它的 sound`);
      }
      const times = timesOf(candidate, shot.id);
      const { mediaId, contentType } = candidate.result;
      const tiles = await readRow(
        times.map((at) => ({
          label: `候选 ${number} · ${(at / 1000).toFixed(1)} 秒`,
          read: () => frame(mediaId, contentType, at, 320),
        })),
      );
      if (!tiles) {
        notes.push(unreadable(number));
        continue;
      }
      const seconds = times.map((at) => `${(at / 1000).toFixed(1)} 秒`).join('、');
      rows.push({
        tiles,
        height: FRAME_HEIGHT,
        label: `候选 ${number}（jobId ${candidate.jobId}），从左到右是 ${seconds} 的画面`,
      });
    }
    return toSheet(rows, notes);
  });

  for (const kind of REFERENCE_KINDS) {
    app.get(`/api/${TABLES[kind]}/:id/contact-sheet`, async (request): Promise<ContactSheet> => {
      const reference = await findReference(
        db,
        kind as ReferenceKind,
        idParamsSchema.parse(request.params).id,
      );
      const { numbers } = querySchema.parse(request.query);
      const { candidates } = await readImageGeneration(db, runtime, reference);
      const { chosen, notes } = pick(candidates, numbers);
      const rows: Row[] = [];
      const placed = await readRow(
        reference.images.map(({ id, purpose }) => ({
          label: `现在的·${IMAGE_PURPOSE_LABELS[purpose]}`,
          read: () => frame(id, 'image/png', 0, 320),
        })),
      );
      if (placed) {
        const purposes: ImagePurpose[] = reference.images.map(({ purpose }) => purpose);
        const label = `现在用着的图，从左到右：${purposes.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}`;
        rows.push({ tiles: placed, height: REFERENCE_HEIGHT, label });
      } else if (reference.images.length > 0) notes.push('现在用着的图读不出来，没有放进来');
      for (const [number, { image, jobId, target }] of chosen) {
        const what = target === 'sheet' ? '一张三视图：正面、侧面、脸部特写' : '一张';
        const read = () => frame(image.id, image.contentType, 0, 640);
        const tiles = await readRow([{ label: `候选 ${number}`, read }]);
        if (!tiles) {
          notes.push(unreadable(number));
          continue;
        }
        const label = `候选 ${number}（jobId ${jobId}），${what}`;
        rows.push({ tiles, height: IMAGE_HEIGHT, label });
      }
      return toSheet(rows, notes);
    });
  }
}

type Row = SheetRow & { label: string };
const unreadable = (number: number) => `候选 ${number} 的画面读不出来，没有放进来`;

/** 一行里的几张图。有一张读不出来，这一行就不放，免得对错位置。 */
async function readRow(
  wanted: readonly { label: string; read: () => Promise<SheetTile['image'] | null> }[],
): Promise<SheetTile[] | null> {
  const tiles: SheetTile[] = [];
  for (const { label, read } of wanted) {
    const image = await read();
    if (!image) return null;
    tiles.push({ image, label });
  }
  return tiles.length > 0 ? tiles : null;
}

/** 挑哪几个来看。编号按生成的先后，放的先后也照它，和网页、给 agent 的数据都一样。 */
function pick<T extends { jobId: string }>(
  all: readonly T[],
  wanted: readonly number[] | undefined,
): { chosen: [number, T][]; notes: string[] } {
  if (all.length === 0) throw new ApiError(404, 'not_found', '还没有候选可以看');
  const list = numbered(all);
  const chosen = wanted
    ? wanted.map((number) => {
        const found = list.find(([own]) => own === number);
        if (!found) throw new ApiError(404, 'not_found', `没有候选 ${number}`);
        return found;
      })
    : list.slice(0, CANDIDATES_MAX);
  const others = list
    .filter((one) => !chosen.includes(one))
    .map(([number]) => number)
    .toReversed();
  const notes =
    others.length > 0
      ? [`还有 ${others.length} 个没有放进来：候选 ${others.slice(0, 20).join('、')}`]
      : [];
  // 同一个写了两遍的只放一次。
  return { chosen: [...new Set(chosen)].sort(([a], [b]) => a - b), notes };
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

async function toSheet(rows: readonly Row[], notes: string[]): Promise<ContactSheet> {
  if (rows.length === 0) throw new ApiError(404, 'not_found', '这几个候选的画面都读不出来');
  const image = await composeSheet(rows);
  return {
    contentType: 'image/jpeg',
    base64: image.toString('base64'),
    rows: rows.map(({ label }) => label),
    notes,
  };
}
