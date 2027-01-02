import type { Database } from '@green-fruit/db';
import { addImportedVideo } from '@green-fruit/jobs';
import { convertVideo, limitConcurrency, type MediaStore } from '@green-fruit/media';
import { importedInput, type VideoInput } from '@green-fruit/models';
import {
  type ImportedVideo,
  VIDEO_IMPORT_LIMITS,
  videoImportQuerySchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { currentUser } from '../access.ts';
import { ApiError } from '../errors.ts';
import { onClosed } from '../on-closed.ts';
import { readSegment } from '../segments.ts';
import { limitBytes, storeUpload } from '../uploads.ts';
import { idParamsSchema } from './settings.ts';

/** 同时转换几个，每个要开几个 FFmpeg。其余的排队。 */
const MAX_CONVERTING = 2;
/** 连同排队的，最多同时收几个。每个最多占着磁盘上的一整份，所以多的不收。 */
const MAX_UPLOADS = 6;

/** 把在别处做好的视频导进一个镜头，成为它的候选，见 ADR 0038。不花钱，也不自动选用。 */
export function videoImportRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  const convert = limitConcurrency(MAX_CONVERTING);
  let uploading = 0;
  app.register(async (uploads) => {
    // 在收内容之前就数。登录已经先查过。
    uploads.addHook('onRequest', async (_request, reply) => {
      if (uploading >= MAX_UPLOADS) {
        // 用 429，不用 5xx：界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
        throw new ApiError(429, 'too_many_uploads', '同时导入的视频太多，请等前面的导好再试');
      }
      uploading += 1;
      onClosed(reply, () => {
        uploading -= 1;
      });
    });
    // 文件大，边收边写进临时文件，不放进内存。类型固定，因为浏览器按扩展名填写的类型不可信。
    uploads.addContentTypeParser(
      'application/octet-stream',
      { bodyLimit: VIDEO_IMPORT_LIMITS.maxBytes },
      (_request, body, done) => done(null, body),
    );
    uploads.post('/api/shots/:id/videos', async (request, reply): Promise<ImportedVideo> => {
      const { id: shotId } = idParamsSchema.parse(request.params);
      const { requestId, name } = videoImportQuerySchema.parse(request.query);
      const body = request.body as AsyncIterable<Uint8Array> | undefined;
      if (!body || !(Symbol.asyncIterator in body)) {
        throw new ApiError(400, 'invalid_input', '没有收到视频');
      }
      const shot = await db
        .selectFrom('shots')
        .select(['segment_id', 'work_id'])
        .where('id', '=', shotId)
        .executeTakeFirst();
      if (!shot) throw new ApiError(404, 'not_found', '没有这个镜头');
      // 重复的请求不再处理一遍。
      const before = await findImported(db, requestId, shot.work_id);
      if (before) return before;

      // 对方断开了，或者主人让 agent 停下，就不用再转。
      const gone = new AbortController();
      const stopWatching = onClosed(reply, () => gone.abort());
      const signals = [gone.signal, ...(request.stopSignal ? [request.stopSignal] : [])];
      const signal = AbortSignal.any(signals);
      const content = await readSegment(db, shot.segment_id);
      const { aspectRatio } = content.snapshot;
      const { frameRate, isOriginal, ...file } = await storeUpload(
        media,
        limitBytes(body, VIDEO_IMPORT_LIMITS.maxBytes),
        // 排队的时候不占着处理器，文件已经收好了。
        (path, output) =>
          convert(() => convertVideo(path, output, { aspectRatio, signal }), signal),
        'unsuitable_video',
      ).finally(stopWatching);
      const added = await addImportedVideo(db, {
        ...{ requestId, workId: content.workId, userId: currentUser(request).id },
        activityId: request.agent?.activityId ?? null,
        segmentId: content.id,
        shots: content.shots,
        input: importedInput(content.snapshot, { name, frameRate, isOriginal }, file.durationMs),
        file,
      });
      if (!added) {
        throw new ApiError(
          409,
          'not_ready',
          '导入的时候这几个镜头刚刚改过分法，没有导入。请再试一次',
        );
      }
      const made = await findImported(db, requestId, content.workId);
      if (!made) throw new Error('导入的视频没有写入');
      if (added.created) reply.code(201);
      return made;
    });
  });
}

/** 这个编号导进来过的。 */
async function findImported(
  db: Kysely<Database>,
  requestId: string,
  workId: string,
): Promise<ImportedVideo | null> {
  const row = await db
    .selectFrom('jobs')
    .leftJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .leftJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'jobs.work_id', 'media.id as media_id'])
    .select(['media.duration_ms', 'media.width', 'media.height'])
    .select(sql<VideoInput['imported'] | null>`jobs.input->'imported'`.as('imported'))
    .where('jobs.request_id', '=', requestId)
    .executeTakeFirst();
  if (!row) return null;
  // 编号是别的作品的，或者不是导入用的，不能把那边的内容给出去。
  if (row.work_id !== workId || !row.imported || !row.media_id) {
    throw new ApiError(409, 'request_reused', '这个请求已经用过了，请刷新页面再试');
  }
  const { frameRate, isOriginal } = row.imported;
  return {
    ...{ jobId: row.id, mediaId: row.media_id, durationMs: row.duration_ms ?? 0 },
    ...{ width: row.width ?? 0, height: row.height ?? 0, frameRate, isOriginal },
  };
}
