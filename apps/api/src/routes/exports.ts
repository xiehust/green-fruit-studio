import type { Database } from '@green-fruit/db';
import { removeIfUnreferenced } from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type EpisodeExports,
  type ExportKind,
  mediaIdsOf,
  newExportInputSchema,
  PACK_TOO_LARGE,
  SPACE_RESERVE,
  toFileName,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { currentUser } from '../access.ts';
import { violatesForeignKey } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { cancelQueuedExports, planOf, readExports, spaceFor } from '../exports.ts';
import { readFinalView } from '../final-cuts.ts';
import { sendMedia } from './media.ts';
import { idParamsSchema } from './settings.ts';

/** 导出成片：提交、看进度、取消、下载和删掉。不花钱，真正的活由后台做，见 apps/worker/src/exports.ts。 */
export function exportRoutes(
  app: FastifyInstance,
  options: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
) {
  const { db, media, runtime } = options;
  const missing = () => new ApiError(404, 'not_found', '没有这一份导出，可能已经删掉了');

  app.get('/api/episodes/:id/exports', async (request): Promise<EpisodeExports> => {
    return readExports(options, idParamsSchema.parse(request.params).id);
  });

  app.post('/api/episodes/:id/exports', async (request, reply): Promise<{ id: string }> => {
    const { id: episodeId } = idParamsSchema.parse(request.params);
    const { requestId, kind, fingerprint } = newExportInputSchema.parse(request.body);
    const find = () =>
      db
        .selectFrom('exports')
        .select(['id', 'episode_id', 'kind'])
        .where('request_id', '=', requestId)
        .executeTakeFirst();
    const same = (row: { id: string; episode_id: string; kind: ExportKind }) => {
      if (row.episode_id === episodeId && row.kind === kind) return { id: row.id };
      throw new ApiError(409, 'request_reused', '这个请求已经用过了，请刷新页面再试');
    };
    // 没收到回答又发了一次的，不再做第二份。
    const before = await find();
    if (before) return same(before);

    const view = await readFinalView(db, runtime, episodeId);
    const plan = await planOf(db, view, kind);
    if (plan.shots.length === 0) throw new ApiError(409, 'not_ready', '这一集还没有镜头');
    const changed = () =>
      new ApiError(409, 'quote_changed', '这一集的内容刚刚变了，没有导出。请看过最新的再导出');
    // 页面上只有一份指纹，两种都用它：素材包用的内容它都包括了。
    if (view.fingerprint !== fingerprint) throw changed();
    const { bytes, isTooLarge } = await spaceFor(db, kind, plan);
    if (isTooLarge) throw new ApiError(409, 'not_ready', PACK_TOO_LARGE);
    const lack = bytes + SPACE_RESERVE - (await media.freeBytes());
    if (lack > 0) {
      const message = `磁盘空间不够，还差 ${Math.ceil(lack / 1024 / 1024)} MB，没有导出`;
      throw new ApiError(413, 'storage_full', message);
    }
    const created = await db
      .transaction()
      .execute(async (trx) => {
        if (request.agent) await refuseUnfinished(trx, episodeId);
        const row = await trx
          .insertInto('exports')
          .values({
            ...{ request_id: requestId, work_id: view.timeline.workId, episode_id: episodeId },
            ...{ kind, plan: JSON.stringify(plan), created_by: currentUser(request).id },
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst();
        const ids = mediaIdsOf(plan);
        if (row && ids.length > 0) {
          await trx
            .insertInto('export_files')
            .values(
              ids.map((media_id) => ({
                ...{ export_id: row.id, work_id: view.timeline.workId, media_id },
              })),
            )
            .execute();
        }
        return row;
      })
      .catch((error) => {
        // 核对之后、写入之前，要用的音乐刚好被删掉了。
        throw violatesForeignKey(error) ? changed() : error;
      });
    if (created) {
      reply.code(201);
      return { id: created.id };
    }
    // 同一个请求同时到达了两次。
    const existing = await find();
    if (!existing) throw new Error('导出没有写入，也找不到已有的记录');
    return same(existing);
  });

  app.post('/api/exports/:id/cancel', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const now = sql<Date>`now()`;
    // 还没有开始的当场取消；正在做的由后台停下，一两秒之内。已经有结果的不变。
    const waiting = await db
      .transaction()
      .execute((trx) => cancelQueuedExports(trx, sql<boolean>`id = ${id}`));
    if (!waiting) {
      await db
        .updateTable('exports')
        .set({ cancel_requested_at: now })
        .where('id', '=', id)
        .where('status', '=', 'running')
        .execute();
      const row = await db
        .selectFrom('exports')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) throw missing();
    }
    return reply.code(204).send();
  });

  app.delete('/api/exports/:id', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const removed = await db.transaction().execute(async (trx) => {
      const row = await trx
        .deleteFrom('exports')
        .where('id', '=', id)
        .where('status', 'not in', ['queued', 'running'])
        .returning('media_id')
        .executeTakeFirst();
      if (row?.media_id) {
        await trx.deleteFrom('media_files').where('id', '=', row.media_id).execute();
      }
      return row;
    });
    if (removed?.media_id) await removeIfUnreferenced(db, media, removed.media_id);
    if (removed) return reply.code(204).send();
    const row = await db.selectFrom('exports').select('id').where('id', '=', id).executeTakeFirst();
    if (row) throw new ApiError(409, 'busy', '这一份正在做，请先取消，再删');
    // 已经删掉的再删一次，也算删好了。
    return reply.code(204).send();
  });

  app.get('/api/exports/:id/download', async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const row = await db
      .selectFrom('exports')
      .innerJoin('media_files as file', 'file.id', 'exports.media_id')
      .innerJoin('works', 'works.id', 'exports.work_id')
      .innerJoin('episodes', 'episodes.id', 'exports.episode_id')
      .select([
        'file.id',
        'file.content_type',
        'file.byte_size',
        'exports.created_at',
        'exports.kind',
      ])
      .select('works.name')
      .select(
        sql<number>`(
          select count(*)::int from episodes as earlier
          where earlier.work_id = episodes.work_id and earlier.position <= episodes.position
        )`.as('order'),
      )
      .where('exports.id', '=', id)
      .executeTakeFirst();
    if (!row) throw missing();
    return sendMedia(request, reply, media, {
      id: row.id,
      contentType: row.content_type,
      byteSize: row.byte_size,
      saveAs: fileName(row),
    });
  });
}

/** agent 一次只能有一份，不然它反复提，会一直占着机器。先锁住这一集，同时来两次的也只有一份。 */
async function refuseUnfinished(db: Kysely<Database>, episodeId: string): Promise<void> {
  await db
    .selectFrom('episodes')
    .select('id')
    .where('id', '=', episodeId)
    .forNoKeyUpdate()
    .execute();
  const unfinished = await db
    .selectFrom('exports')
    .select('id')
    .where('episode_id', '=', episodeId)
    .where('status', 'in', ['queued', 'running'])
    .limit(1)
    .executeTakeFirst();
  if (!unfinished) return;
  const message =
    '这一集还有一份导出没有做完，不能再导。用 read_final 看进度；主人不要那一份的话，请他在成片页取消';
  throw new ApiError(409, 'not_ready', message);
}

/** 各个系统的文件名里都能用的写法。时间用服务器的时区，和主人的电脑一样。 */
function fileName({
  name,
  order,
  kind,
  created_at: at,
}: {
  name: string;
  order: number;
  kind: ExportKind;
  created_at: Date;
}): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const day = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}${pad(at.getMinutes())}`;
  const what = kind === 'pack' ? '素材包 ' : '';
  const extension = kind === 'pack' ? 'zip' : 'mp4';
  return `${toFileName(name, 80) || '成片'} 第${order}集 ${what}${day}-${time}.${extension}`;
}
