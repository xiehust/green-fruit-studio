import type { Database } from '@green-fruit/db';
import { addRecording } from '@green-fruit/jobs';
import { convertRecording, limitConcurrency, type MediaStore } from '@green-fruit/media';
import type { SpeechInput } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { RECORDING_LIMITS, recordingUploadQuerySchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { violatesForeignKey } from '../database-errors.ts';
import { findShot } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { onClosed } from '../on-closed.ts';
import { quoteSpeech } from '../quotes.ts';
import { storeUpload } from '../uploads.ts';
import { idParamsSchema } from './settings.ts';

/** 同时转换几段录音，每段要开几个 FFmpeg。其余的排队。 */
const MAX_CONVERTING = 3;
/** 连同排队的，最多同时收几个。每个都占着内存里的整个文件，所以多的不收。 */
const MAX_UPLOADS = 12;

/** 给一句台词上传自己的录音，成为它的一个配音候选。 */
export function recordingRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  const convert = limitConcurrency(MAX_CONVERTING);
  let uploading = 0;
  app.register(async (uploads) => {
    // 在读入文件之前就数，否则多的文件还是会占内存。登录已经先查过。
    uploads.addHook('onRequest', async (_request, reply) => {
      if (uploading >= MAX_UPLOADS) {
        // 用 429，不用 5xx：界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
        const message = '同时上传的录音太多，请等前面的传好再试';
        throw new ApiError(429, 'too_many_uploads', message);
      }
      uploading += 1;
      // 中途断开的也会触发，所以名额一定会还回来。
      onClosed(reply, () => {
        uploading -= 1;
      });
    });
    // 录音直接放在请求内容里。类型固定，因为浏览器按扩展名填写的类型不可信。
    uploads.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: RECORDING_LIMITS.maxBytes },
      (_request, body, done) => done(null, body),
    );
    uploads.post('/api/lines/:id/recordings', async (request, reply) => {
      const { id: lineId } = idParamsSchema.parse(request.params);
      const { requestId, fingerprint } = recordingUploadQuerySchema.parse(request.query);
      if (!Buffer.isBuffer(request.body)) {
        throw new ApiError(400, 'invalid_input', '没有收到录音');
      }
      // 重复的请求不再处理一遍。这时台词可能又改了，所以先看有没有，再核对。
      if (await isUploaded(db, requestId)) return reply.code(204).send();

      const line = await db
        .selectFrom('lines')
        .select(['shot_id', 'character_id'])
        .where('id', '=', lineId)
        .executeTakeFirst();
      if (!line) throw changed();
      const shot = await findShot(db, line.shot_id);
      const quote = (await quoteSpeech(db, runtime, shot)).find((one) => one.lineId === lineId);
      const text = shot.lines.find((one) => one.id === lineId)?.text;
      if (!quote || text === undefined || quote.fingerprint !== fingerprint) throw changed();

      const body = request.body;
      const { quiet, ...file } = await convert(
        () => storeUpload(media, body, convertRecording, 'unsuitable_recording'),
        new AbortController().signal,
      );
      const input: SpeechInput = {
        text,
        voiceId: '',
        uploaded: true,
        ...(quiet ? { quiet } : {}),
        characterId: line.character_id,
        scenario: 'success',
      };
      await addRecording(db, {
        requestId,
        workId: shot.work.id,
        userId: currentUser(request).id,
        shot,
        lineId,
        input,
        file,
      }).catch((error) => {
        // 核对之后、写入之前，这句台词刚好被删掉了。
        throw violatesForeignKey(error) ? changed() : error;
      });
      return reply.code(204).send();
    });
  });
}

const isUploaded = async (db: Kysely<Database>, requestId: string) =>
  (await db
    .selectFrom('jobs')
    .select('id')
    .where('request_id', '=', requestId)
    .executeTakeFirst()) !== undefined;

const changed = () =>
  new ApiError(409, 'quote_changed', '这句台词或它的配音刚刚变了，没有上传。请看过最新的再上传');
