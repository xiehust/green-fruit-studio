import type { Database } from '@green-fruit/db';
import { composeSheet, composeStill, type MediaStore } from '@green-fruit/media';
import type { PlateBasis } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { encodeTrack, stageTrack } from '@green-fruit/previz';
import { drawStills } from '@green-fruit/previz/node';
import {
  type ContactSheet,
  type Picture,
  PLATE_SIDE_LABELS,
  PLATE_SIDES,
  type PlateSide,
  PREVIZ_SIZES,
  pictureChoiceSchema,
  pictureSubmissionSchema,
  type ScenePictures,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';
import { orBusy } from '../previzes.ts';
import {
  choosePicture,
  keyOfItem,
  lockPictures,
  planPictures,
  readScenePictures,
  toPictureJobs,
} from '../scene-pictures.ts';
import { submit, submitOnce } from '../submission.ts';
import { idParamsSchema } from './settings.ts';

const sheetQuerySchema = z.strictObject({
  /** 看哪几个镜头，写镜头的编号，用逗号隔开。不写就看最前面的几个。 */
  numbers: z
    .string()
    .regex(/^\d{1,6}(,\d{1,6}){0,3}$/)
    .transform((text) => text.split(',').map(Number))
    .optional(),
  /** 改看这一面的空景。这时 numbers 是空景候选的编号。 */
  plate: z.enum(PLATE_SIDES).optional(),
});
const ROWS_MAX = 4;
/** 每个镜头除了站位图，再放几张出好的。 */
const SHOWN_MAX = 3;
const TILE_SIDE = 448;

/** 空景和开场图：看、出、选。用主人自己的机器，不收钱。见 ADR 0034。 */
export function scenePictureRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  const url = '/api/scenes/:id/pictures';
  app.get(url, async (request): Promise<ScenePictures> => {
    return readScenePictures(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.post(url, async (request, reply): Promise<ScenePictures> => {
    const { id } = idParamsSchema.parse(request.params);
    const input = pictureSubmissionSchema.parse(request.body);
    const isNew = await submitOnce(db, input.requestId, async () => {
      const plan = await readConsistently(db, (snapshot) => planPictures(snapshot, runtime, id));
      await submit(db, {
        requestId: input.requestId,
        workId: plan.view.workId,
        userId: currentUser(request).id,
        agent: request.agent,
        jobs: toPictureJobs(plan, input),
        recheck: async (trx) => {
          await lockPictures(trx, { sceneId: id, workId: plan.view.workId });
          const now = await planPictures(trx, runtime, id);
          const slots = new Map<string, string>([
            ...now.view.plates.map((one) => [one.side, one.fingerprint] as const),
            ...now.view.openings.map((one) => [one.shotId, one.fingerprint] as const),
          ]);
          return input.items.every((item) => slots.get(keyOfItem(item)) === item.fingerprint);
        },
      });
    });
    reply.code(isNew ? 201 : 200);
    return readScenePictures(db, runtime, id);
  });

  app.post(`${url}/choice`, async (request): Promise<ScenePictures> => {
    const { id } = idParamsSchema.parse(request.params);
    const choice = pictureChoiceSchema.parse(request.body);
    await choosePicture(db, runtime, id, currentUser(request).id, choice);
    return readScenePictures(db, runtime, id);
  });

  /** 一个镜头一行：站位图，再是出好的几张，选中的和最新的，照编号排。给 agent 对照着看。 */
  app.get(`${url}/contact-sheet`, async (request): Promise<ContactSheet> => {
    const { id } = idParamsSchema.parse(request.params);
    const { numbers, plate: side } = sheetQuerySchema.parse(request.query);
    const plan = await readConsistently(db, (snapshot) => planPictures(snapshot, runtime, id));
    const { view, stage } = plan;
    if (side) return plateSheet(media, plan, side, numbers);
    const wanted = stage.infos.flatMap((info, index) => {
      const [shot, opening] = [stage.shots[index], view.openings[index]];
      if (!shot || !opening || (numbers && !numbers.includes(info.number))) return [];
      return [{ info, shot, opening }];
    });
    const shown = wanted.slice(0, ROWS_MAX);
    if (shown.length === 0) throw new ApiError(404, 'not_found', '这一场没有这几个镜头');
    const full = PREVIZ_SIZES[stage.aspectRatio];
    const scale = TILE_SIDE / Math.max(full.width, full.height);
    const size = {
      width: Math.round(full.width * scale),
      height: Math.round(full.height * scale),
    };
    const figures = await orBusy(
      drawStills(
        // 这里的是出图时照着画的那一张：没有写出场的也在上面，才对得上人数。
        shown.map(({ shot }) => encodeTrack(stageTrack(stage.people, shot, stage.aspectRatio))),
        // 没有空景的，看灰色的地面。
        { ...size, isCutout: shown.every(({ opening }) => opening.plate !== null) },
        request.stopSignal,
      ),
    );
    const rows = await Promise.all(
      shown.map(async ({ info, opening }, index) => {
        const drawn = { data: figures[index] as Uint8Array, ...size };
        const { plate, candidates, chosen } = opening;
        const isCutout = shown.every((one) => one.opening.plate !== null);
        const still =
          plate && isCutout
            ? await composeStill(media.localPath(plate.mediaId), plate.crop, size, drawn)
            : drawn;
        const picked = candidates.filter(({ jobId }) => jobId === chosen);
        const latest = candidates
          .filter(({ jobId }) => jobId !== chosen)
          .slice(-(SHOWN_MAX - picked.length));
        const own = [...picked, ...latest].sort((a, b) => a.number - b.number);
        const where = `镜头 ${info.number}`;
        const made = own.map(async ({ mediaId, number }) => ({
          image: await readAll(media, mediaId),
          label: `${where} · 第 ${number} 张`,
        }));
        return {
          tiles: [{ image: still, label: `${where} · 站位图` }, ...(await Promise.all(made))],
          candidates: own,
        };
      }),
    );
    const image = await composeSheet(rows.map(({ tiles }) => ({ tiles, height: size.height })));
    return {
      contentType: 'image/jpeg',
      base64: image.toString('base64'),
      rows: rows.map(({ candidates }, index) => {
        const { info, opening } = shown[index] as (typeof shown)[number];
        const list = candidates.map((one) => describePicture(one, opening.chosen));
        return list.length > 0
          ? `镜头 ${info.number}，从左到右：站位图、${list.join('、')}`
          : `镜头 ${info.number}：只有站位图，还没有出开场图`;
      }),
      notes: [
        ...(wanted.length > shown.length
          ? [`一次最多看 ${ROWS_MAX} 个镜头，别的写 numbers 再看`]
          : []),
        ...rows.flatMap(({ candidates }, index) => {
          const { info, opening } = shown[index] as (typeof shown)[number];
          const left = opening.candidates.filter((one) => !candidates.includes(one));
          if (left.length === 0) return [];
          const numbers = left.map(({ number }) => number).join('、');
          return [`镜头 ${info.number} 还有第 ${numbers} 张没有放进来，请主人在舞台页上看`];
        }),
      ],
    };
  });
}

/** 一张候选怎么说。编号和格子里写的一样，旁边就是选它时要填的 jobId。 */
const describePicture = ({ number, jobId, changes }: Picture, chosen: string | null) =>
  `第 ${number} 张（jobId ${jobId}${jobId === chosen ? '，选中的' : ''}${changes.length > 0 ? '，之后改过' : ''}）`;

const PLATE_HEIGHT = 360;
/** 一面空景的候选，一张一行。最上面是照着画的那一张，看得出地方变没变。 */
async function plateSheet(
  media: MediaStore,
  { view, now }: Awaited<ReturnType<typeof planPictures>>,
  side: PlateSide,
  numbers: readonly number[] | undefined,
): Promise<ContactSheet> {
  const plate = view.plates.find((one) => one.side === side);
  const candidates = plate?.candidates ?? [];
  if (candidates.length === 0) {
    const name = PLATE_SIDE_LABELS[side];
    throw new ApiError(404, 'not_found', `${name}的空景还没有出过，没有候选可以看`);
  }
  const missing = (numbers ?? []).filter((number) =>
    candidates.every((one) => one.number !== number),
  );
  if (missing.length > 0) {
    throw new ApiError(404, 'not_found', `没有第 ${missing.join('、')} 张空景`);
  }
  // 没有写明的看选中的和最新的。
  const sorted = candidates.toSorted(
    (a, b) =>
      Number(b.jobId === plate?.chosen) - Number(a.jobId === plate?.chosen) || b.number - a.number,
  );
  const shown = numbers
    ? candidates.filter(({ number }) => numbers.includes(number))
    : sorted.slice(0, ROWS_MAX).toSorted((a, b) => a.number - b.number);
  const from = (now.get(side) as PlateBasis | null)?.from;
  const rows = [
    ...(from
      ? [side === 'front' ? '地点的定稿图' : '现在用的正面空景'].map((name) => ({
          ...{ mediaId: from, tag: name, label: `${name}（照着它画的）` },
        }))
      : []),
    ...shown.map((one) => ({
      mediaId: one.mediaId,
      tag: `第 ${one.number} 张`,
      label: describePicture(one, plate?.chosen ?? null),
    })),
  ];
  const image = await composeSheet(
    await Promise.all(
      rows.map(async ({ mediaId, tag }) => ({
        tiles: [{ image: await readAll(media, mediaId), label: tag }],
        height: PLATE_HEIGHT,
      })),
    ),
  );
  const others = candidates.filter((one) => !shown.includes(one)).map(({ number }) => number);
  return {
    contentType: 'image/jpeg',
    base64: image.toString('base64'),
    rows: rows.map(({ label }) => label),
    notes: others.length > 0 ? [`还有第 ${others.join('、')} 张，numbers 写它们再看`] : [],
  };
}

async function readAll(media: MediaStore, mediaId: string): Promise<Buffer> {
  const content = await media.read(mediaId);
  if (!content) throw new ApiError(404, 'not_found', '有一张图的文件找不到了');
  return Buffer.concat(await content.toArray());
}
