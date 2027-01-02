import type { Database } from '@green-fruit/db';
import { removeIfUnreferenced } from '@green-fruit/jobs';
import {
  convertMusic,
  drawCaption,
  drawLabel,
  drawTitle,
  limitConcurrency,
  type MediaStore,
} from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ASPECT_RATIOS,
  CAPTION_LINES_MAX,
  CAPTION_SIZES,
  DEFAULT_FINAL_SETTINGS,
  type FinalCut,
  type FinalSettings,
  type FinalView,
  finalCutChangesSchema,
  LINE_TEXT_MAX_LENGTH,
  MUSIC_LIMITS,
  MUSICS_MAX,
  type Music,
  musicUploadQuerySchema,
  TITLE_KINDS,
  TITLE_PLACES,
  titleLinesOf,
  titleTextSchema,
} from '@green-fruit/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { createOnce } from '../create-once.ts';
import { violatesForeignKey } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { readFinalCut, readFinalView, readMusics } from '../final-cuts.ts';
import { onClosed } from '../on-closed.ts';
import { requireSameSong } from '../song-cut.ts';
import { limitBytes, storeUpload } from '../uploads.ts';
import { idParamsSchema } from './settings.ts';

/** 同时收几段音乐。一段转好之后可能有 100 MB，多的先不收。 */
const MAX_UPLOADS = 3;

/** 成片页：读取和保存设置，上传音乐，画字幕。都不花钱。 */
export function finalCutRoutes(
  app: FastifyInstance,
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  app.get('/api/episodes/:id/final', async (request): Promise<FinalView> => {
    return readFinalView(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/episodes/:id/final-cut', async (request): Promise<FinalCut> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, ...given } = finalCutChangesSchema.parse(request.body);
    const before = await readFinalCut(db, id);
    await requireSameSong(db, id, before.music, given.music);
    if (before.version === version) {
      await save(db, id, { version, saveId, settings: { ...settingsOf(before), ...clean(given) } });
    }
    const latest = await readFinalCut(db, id);
    if (latest.saveId === saveId) return latest;
    throw new ApiError(409, 'version_conflict', '这一集的成片刚被别人改过，你的修改还没有保存', {
      latest,
    });
  });

  let uploading = 0;
  app.register(async (uploads) => {
    // 在收内容之前就数。登录已经先查过。
    uploads.addHook('onRequest', async (_request, reply) => {
      if (uploading >= MAX_UPLOADS) {
        // 用 429，不用 5xx：界面把 5xx 当作“不确定有没有成功”，而这里确定没有保存。
        throw new ApiError(429, 'too_many_uploads', '同时上传的音乐太多，请等前面的传好再试');
      }
      uploading += 1;
      onClosed(reply, () => {
        uploading -= 1;
      });
    });
    // 文件大，边收边写进临时文件，不放进内存。类型固定，因为浏览器按扩展名填写的类型不可信。
    uploads.addContentTypeParser(
      'application/octet-stream',
      { bodyLimit: MUSIC_LIMITS.maxBytes },
      (_request, body, done) => done(null, body),
    );
    uploads.post('/api/works/:id/musics', async (request, reply): Promise<Music> => {
      const { id: workId } = idParamsSchema.parse(request.params);
      const { requestId, name } = musicUploadQuerySchema.parse(request.query);
      const content = request.body as AsyncIterable<Uint8Array> | undefined;
      if (!content || !(Symbol.asyncIterator in content)) {
        throw new ApiError(400, 'invalid_input', '没有收到音乐');
      }
      const find = async () => {
        const row = await db
          .selectFrom('musics')
          .select(['id', 'work_id'])
          .where('request_id', '=', requestId)
          .executeTakeFirst();
        if (!row) return undefined;
        const [music] = (await readMusics(db, row.work_id)).filter(({ id }) => id === row.id);
        // 编号是别的作品的，不能把那边的内容给出去。
        if (row.work_id !== workId || !music) {
          throw new ApiError(409, 'request_reused', '这个请求已经用过了，请刷新页面再试');
        }
        return music;
      };
      // 重复的请求不再处理一遍。
      const before = await find();
      if (before) return before;
      const work = await db
        .selectFrom('works')
        .select('id')
        .select((eb) =>
          eb
            .selectFrom('musics')
            .select((one) => one.fn.countAll<string>().as('count'))
            .whereRef('musics.work_id', '=', 'works.id')
            .as('count'),
        )
        .where('id', '=', workId)
        .executeTakeFirst();
      if (!work) throw new ApiError(404, 'not_found', '没有这部作品');
      if (Number(work.count) >= MUSICS_MAX) {
        throw new ApiError(409, 'not_ready', `一部作品最多留 ${MUSICS_MAX} 段音乐，请先删掉不用的`);
      }

      const file = await storeUpload(
        media,
        limitBytes(content, MUSIC_LIMITS.maxBytes),
        convertMusic,
        'unsuitable_music',
      );
      const { row, created } = await createOnce(
        '音乐',
        () =>
          db.transaction().execute(async (trx) => {
            await trx
              .insertInto('media_files')
              .values({
                id: file.mediaId,
                request_id: crypto.randomUUID(),
                work_id: workId,
                content_type: file.contentType,
                byte_size: file.byteSize,
                duration_ms: file.durationMs,
              })
              .execute();
            const inserted = await trx
              .insertInto('musics')
              .values({
                request_id: requestId,
                work_id: workId,
                name,
                media_id: file.mediaId,
                created_by: currentUser(request).id,
              })
              .onConflict((conflict) => conflict.column('request_id').doNothing())
              .returning('id')
              .executeTakeFirst();
            return inserted && { ...file, id: inserted.id, name };
          }),
        find,
      );
      if (created) reply.code(201);
      return { id: row.id, name: row.name, mediaId: row.mediaId, durationMs: row.durationMs };
    });
  });

  app.delete('/api/musics/:id', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const mediaId = await db
      .transaction()
      .execute(async (trx) => {
        const music = await trx
          .deleteFrom('musics')
          .where('id', '=', id)
          .returning('media_id')
          .executeTakeFirst();
        if (!music) return null;
        // 正在导出的还要用它的文件时，文件先留着，以后由 media:clean 清理。在 studio 里出的，还是那个任务的结果，候选里
        // 还能再选。
        const { numDeletedRows } = await trx
          .deleteFrom('media_files')
          .where('id', '=', music.media_id)
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('job_files as own')
                  .select('own.media_id')
                  .whereRef('own.media_id', '=', 'media_files.id'),
              ),
            ),
          )
          .where(({ not, exists, selectFrom }) =>
            not(
              exists(
                selectFrom('export_files as used')
                  .select('used.media_id')
                  .whereRef('used.media_id', '=', 'media_files.id'),
              ),
            ),
          )
          .executeTakeFirst();
        return numDeletedRows > 0n ? music.media_id : null;
      })
      .catch((error) => {
        if (!violatesForeignKey(error)) throw error;
        throw new ApiError(409, 'in_use', '有的集正在用这段音乐，请先在那里换掉，再删');
      });
    // 已经删掉的再删一次，也算删好了。
    if (mediaId) await removeIfUnreferenced(db, media, mediaId);
    return reply.code(204).send();
  });

  const draw = limitConcurrency(2);
  const captionQuerySchema = z.strictObject({
    /** 断好的几行，用换行隔开。 */
    text: z
      .string()
      .min(1)
      .max(LINE_TEXT_MAX_LENGTH + CAPTION_LINES_MAX),
    size: z.enum(CAPTION_SIZES),
    aspect: z.enum(ASPECT_RATIOS),
  });
  app.get('/api/captions', async (request, reply) => {
    const { text, size, aspect } = captionQuerySchema.parse(request.query);
    const lines = text.split('\n');
    if (lines.length > CAPTION_LINES_MAX) throw new ApiError(400, 'invalid_input', '字幕太多行了');
    const png = await draw(() => drawCaption(lines, aspect, size), new AbortController().signal);
    return sendPicture(reply, png);
  });
  const titleQuerySchema = z.strictObject({
    text: titleTextSchema,
    kind: z.enum(TITLE_KINDS),
    place: z.enum(TITLE_PLACES),
    aspect: z.enum(ASPECT_RATIOS),
  });
  app.get('/api/captions/title', async (request, reply) => {
    const { text, aspect, ...look } = titleQuerySchema.parse(request.query);
    const png = await draw(
      () => drawTitle(titleLinesOf(text), aspect, look),
      new AbortController().signal,
    );
    return sendPicture(reply, png);
  });
  const labelQuerySchema = z.strictObject({ aspect: z.enum(ASPECT_RATIOS) });
  app.get('/api/captions/label', async (request, reply) => {
    const { aspect } = labelQuerySchema.parse(request.query);
    return sendPicture(reply, await drawLabel(aspect));
  });
}

const sendPicture = (reply: FastifyReply, png: Buffer) =>
  reply.header('content-type', 'image/png').header('x-content-type-options', 'nosniff').send(png);

const settingsOf = ({ episodeId, version, saveId, ...settings }: FinalCut): FinalSettings =>
  settings;
/** 没有写的字段是 undefined，合并时不能盖掉原来的。 */
const clean = (changes: { [Key in keyof FinalSettings]?: FinalSettings[Key] | undefined }) =>
  Object.fromEntries(
    Object.keys(DEFAULT_FINAL_SETTINGS).flatMap((key) => {
      const value = changes[key as keyof FinalSettings];
      return value === undefined ? [] : [[key, value]];
    }),
  ) as Partial<FinalSettings>;

/** version 还是读到的那一版时才写进去，不是就什么都不做。 */
async function save(
  db: Kysely<Database>,
  episodeId: string,
  { version, saveId, settings }: { version: number; saveId: string; settings: FinalSettings },
) {
  const values = {
    settings: JSON.stringify(settings),
    version: version + 1,
    save_id: saveId,
    updated_at: new Date(),
  };
  const write = async (trx: Transaction<Database>) => {
    // 哪几句是唱的会影响报价，所以正在提交生成的，等它提交完再写，见 submission.ts 的 lockContent。
    const { work_id } = await trx
      .selectFrom('episodes')
      .select('work_id')
      .where('id', '=', episodeId)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    const written =
      version === 1
        ? trx
            .insertInto('final_cuts')
            .values({ episode_id: episodeId, work_id, ...values })
            .onConflict((conflict) => conflict.column('episode_id').doNothing())
        : trx
            .updateTable('final_cuts')
            .set(values)
            .where('episode_id', '=', episodeId)
            .where('version', '=', version);
    await written.execute();
  };
  await db
    .transaction()
    .execute(write)
    .catch(async (error) => {
      if (!violatesForeignKey(error)) throw error;
      // 这一集刚被删掉时，这里就说没有这一集。
      await readFinalCut(db, episodeId);
      // 音乐刚被删掉，或者是别的作品的。
      throw new ApiError(400, 'invalid_input', '这段音乐已经删掉了，请另选一段');
    });
}
