import type { Database } from '@green-fruit/db';
import {
  inspectImage,
  type MediaStore,
  StorageFullError,
  UnsuitableImageError,
} from '@green-fruit/media';
import {
  approvalInputSchema,
  EXTRA_IMAGES_MAX,
  EXTRA_PURPOSES,
  IMAGE_LIMITS,
  IMAGE_PURPOSE_LABELS,
  type ImageInfo,
  type ImagePurpose,
  imageUploadQuerySchema,
  missingPurposes,
  REFERENCE_KIND_LABELS,
  REFERENCE_KINDS,
  REQUIRED_PURPOSES,
  type Reference,
  type ReferenceKind,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { ApiError } from '../errors.ts';
import { OWNER_COLUMNS, TABLES } from '../references.ts';
import { findReference, idParamsSchema } from './settings.ts';

const imageParamsSchema = z.object({ id: z.uuid(), imageId: z.uuid() });

/** 造型和地点的参考图和定稿。 */
export function referenceRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  app.register(async (uploads) => {
    // 图片直接放在请求内容里。类型固定，因为浏览器按扩展名填写的类型不可信。
    uploads.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: IMAGE_LIMITS.maxBytes },
      (_request, body, done) => done(null, body),
    );
    for (const kind of REFERENCE_KINDS) {
      uploads.post(`/api/${TABLES[kind]}/:id/images`, async (request): Promise<Reference> => {
        const { id } = idParamsSchema.parse(request.params);
        const query = imageUploadQuerySchema.parse(request.query);
        requirePurpose(kind, query.purpose);
        if (!Buffer.isBuffer(request.body)) {
          throw new ApiError(400, 'invalid_input', '没有收到图片');
        }
        const owner = await findReference(db, kind, id);
        if (await isAlreadyUploaded(db, query.requestId)) return owner;

        const info = await inspectImage(request.body).catch((error) => {
          if (!(error instanceof UnsuitableImageError)) throw error;
          throw new ApiError(400, 'unsuitable_image', error.message);
        });
        const mediaId = crypto.randomUUID();
        // 先写文件。之后无论在哪里中断，最多多出一个没有记录的文件，由 media:clean 清理。
        // 写库出错时也不在这里删文件，因为出错不代表没有提交。
        await media.write(mediaId, request.body).catch((error) => {
          if (!(error instanceof StorageFullError)) throw error;
          request.log.error({ err: error }, '存储空间不够，图片没有保存');
          // 用 413，不用 5xx：界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
          const message = '服务器的存储空间不够，请联系管理员';
          throw new ApiError(413, 'storage_full', message);
        });
        await db.transaction().execute(async (trx) => {
          await lockReference(trx, kind, id);
          const added = await trx
            .insertInto('media_files')
            .values({
              ...toMediaRow(info),
              id: mediaId,
              request_id: query.requestId,
              work_id: owner.work.id,
            })
            .onConflict((conflict) => conflict.column('request_id').doNothing())
            .returning('id')
            .executeTakeFirst();
          if (added) await placeImage(trx, kind, id, { ...query, mediaId });
        });
        return findReference(db, kind, id);
      });
    }
  });

  for (const kind of REFERENCE_KINDS) {
    const url = `/api/${TABLES[kind]}/:id`;

    app.delete(`${url}/images/:imageId`, async (request): Promise<Reference> => {
      const { id, imageId } = imageParamsSchema.parse(request.params);
      await db.transaction().execute(async (trx) => {
        await lockReference(trx, kind, id);
        await trx
          .deleteFrom('reference_images')
          .where('media_id', '=', imageId)
          .where(OWNER_COLUMNS[kind], '=', id)
          .execute();
      });
      return findReference(db, kind, id);
    });

    app.post(`${url}/approvals`, async (request): Promise<Reference> => {
      const { id } = idParamsSchema.parse(request.params);
      const input = approvalInputSchema.parse(request.body);
      const userId = currentUser(request).id;
      await db.transaction().execute(async (trx) => {
        // 锁住之后再读取，核对的内容到提交前都不会变。
        await lockReference(trx, kind, id);
        const latest = await findReference(trx, kind, id);
        requireApprovable(latest);
        const seen =
          input.version === latest.version &&
          input.characterVersion === latest.character?.version &&
          sameIds(
            input.imageIds,
            latest.images.map((image) => image.id),
          );
        if (!seen) {
          const message = '内容或图片刚被改过，没有定稿。请核对最新内容后再确认';
          throw new ApiError(409, 'version_conflict', message, { latest });
        }
        // 内容和当前定稿一样，不用再建一版。所以重复确认是安全的，不需要请求编号。
        if (latest.status === 'approved') return;
        await insertApproval(trx, latest, userId);
      });
      return findReference(db, kind, id);
    });
  }
}

/** 锁住造型或地点，造型还会锁住所属的角色。改图和定稿都要先锁，一个一个来。 */
export async function lockReference(trx: Transaction<Database>, kind: ReferenceKind, id: string) {
  if (kind === 'look') {
    // 先锁角色再锁造型，和删除角色时的顺序一致。
    await trx
      .selectFrom('characters')
      .select('id')
      .where('id', '=', (eb) =>
        eb.selectFrom('looks').select('looks.character_id').where('looks.id', '=', id),
      )
      .forShare()
      .execute();
  }
  await trx.selectFrom(TABLES[kind]).select('id').where('id', '=', id).forUpdate().execute();
}

async function isAlreadyUploaded(db: Kysely<Database>, requestId: string): Promise<boolean> {
  const row = await db
    .selectFrom('media_files')
    .select('id')
    .where('request_id', '=', requestId)
    .executeTakeFirst();
  return row !== undefined;
}

const toMediaRow = (info: ImageInfo) => ({
  content_type: info.contentType,
  byte_size: info.byteSize,
  width: info.width,
  height: info.height,
});

/**
 * 把一个已经保存的媒体文件用作参考图。上传的图和出好的图都走这里。
 * replaces 是用户看到的旧图，和现在的对不上，说明别人刚换过。
 */
export async function placeImage(
  trx: Transaction<Database>,
  kind: ReferenceKind,
  ownerId: string,
  {
    mediaId,
    purpose,
    replaces,
  }: { mediaId: string; purpose: ImagePurpose; replaces?: string | undefined },
) {
  const { images, work } = await findReference(trx, kind, ownerId);
  const samePurpose = images.filter((image) => image.purpose === purpose);
  const label = IMAGE_PURPOSE_LABELS[purpose];
  // 已经放在这里了，重复点一次没有影响。
  if (samePurpose.some(({ id }) => id === mediaId)) return;
  if (REQUIRED_PURPOSES[kind].includes(purpose)) {
    if (samePurpose[0]?.id !== replaces) {
      const message = `${label}图刚被别人换过，你的图没有放上去。请看过现在的图再决定`;
      const latest = await findReference(trx, kind, ownerId);
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    if (replaces) {
      await trx.deleteFrom('reference_images').where('media_id', '=', replaces).execute();
    }
  } else if (samePurpose.length >= EXTRA_IMAGES_MAX) {
    throw new ApiError(409, 'too_many_images', `${label}最多 ${EXTRA_IMAGES_MAX} 张，请先移除一张`);
  }
  await trx
    .insertInto('reference_images')
    .values({ media_id: mediaId, work_id: work.id, [OWNER_COLUMNS[kind]]: ownerId, purpose })
    .execute();
}

function requirePurpose(kind: ReferenceKind, purpose: ImagePurpose) {
  if ([...REQUIRED_PURPOSES[kind], ...EXTRA_PURPOSES[kind]].includes(purpose)) return;
  const message = `${REFERENCE_KIND_LABELS[kind]}没有“${IMAGE_PURPOSE_LABELS[purpose]}”这种用途的图片`;
  throw new ApiError(400, 'invalid_input', message);
}

function requireApprovable(reference: Reference) {
  if (reference.disabledAt || reference.character?.disabledAt) {
    throw new ApiError(409, 'disabled', '已停用的不能定稿，请先恢复使用');
  }
  const missing = missingPurposes(reference.kind, reference.images);
  if (missing.length > 0) {
    const labels = missing.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、');
    throw new ApiError(409, 'images_missing', `还缺${labels}图，不能定稿`);
  }
}

async function insertApproval(trx: Transaction<Database>, reference: Reference, userId: string) {
  const last = await trx
    .selectFrom('approved_references')
    .select('number')
    .where(OWNER_COLUMNS[reference.kind], '=', reference.id)
    .orderBy('number', 'desc')
    .limit(1)
    .executeTakeFirst();
  const { id } = await trx
    .insertInto('approved_references')
    .values({
      work_id: reference.work.id,
      [OWNER_COLUMNS[reference.kind]]: reference.id,
      // 撤回的也占着编号，不能重复用。
      number: (last?.number ?? 0) + 1,
      name: reference.name,
      description: reference.description,
      character_name: reference.characterName,
      character_appearance: reference.characterAppearance,
      approved_by: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('approved_reference_images')
    .values(
      reference.images.map((image) => ({
        approved_id: id,
        media_id: image.id,
        work_id: reference.work.id,
        purpose: image.purpose,
      })),
    )
    .execute();
}

/** 顺序不重要。重复的编号不算相同。 */
function sameIds(a: string[], b: string[]): boolean {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
