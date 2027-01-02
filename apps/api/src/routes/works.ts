import type { Database, WorksTable } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  newWorkInputSchema,
  type Work,
  type WorkSummary,
  workChangesSchema,
} from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Kysely, type Selectable, sql } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { ApiError } from '../errors.ts';
import { readVideoDefault, requireVideoModel } from '../video-models.ts';
import { readWorkSummary } from '../work-summary.ts';

const paramsSchema = z.object({ id: z.uuid() });

function toWork(row: Selectable<WorksTable>): Work {
  return {
    id: row.id,
    name: row.name,
    kind: row.work_kind,
    aspectRatio: row.aspect_ratio,
    styleType: row.style_type,
    styleDescription: row.style_description,
    budgetLimitCents: row.budget_limit_cents,
    videoModel: row.video_model,
    videoMode: row.video_mode,
    fillsSound: row.fills_sound_since !== null,
    speaking: row.speaking,
    version: row.version,
    saveId: row.save_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    archivedAt: row.archived_at?.toISOString() ?? null,
  };
}

function requireBudgetPermission(request: FastifyRequest) {
  if (currentUser(request).role !== 'admin') {
    throw new ApiError(403, 'forbidden', '只有管理员可以设置预算上限');
  }
}

export function workRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  const findWork = async (id: string): Promise<Work> => {
    const row = await db
      .selectFrom('works')
      .selectAll()
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', '没有这部作品');
    return toWork(row);
  };

  /** 没有归档的作品。归档的另外列，见 archive.ts。 */
  app.get('/api/works', async (): Promise<Work[]> => {
    const rows = await db
      .selectFrom('works')
      .selectAll()
      .where('archived_at', 'is', null)
      .orderBy('updated_at', 'desc')
      .execute();
    return rows.map(toWork);
  });

  app.post('/api/works', async (request, reply): Promise<Work> => {
    const input = newWorkInputSchema.parse(request.body);
    if (input.budgetLimitCents != null) requireBudgetPermission(request);
    // 响应丢失后，界面会用同一个编号重试。已经建过就返回那一部，不再新建。
    const findExisting = () =>
      db
        .selectFrom('works')
        .selectAll()
        .where('request_id', '=', input.requestId)
        .executeTakeFirst();
    const before = await findExisting();
    // 没收到回答的那一次又来了，不能把删掉的再建出来。
    if (before?.deleted_at) throw new ApiError(404, 'not_found', '这部作品已经删掉了');
    if (before) return toWork(before);
    if (input.videoModel) await requireVideoModel(db, runtime, input.videoModel);
    // 没有写明时照整个 studio 的默认。它现在用不了也照样记下，生成时会说明原因，不悄悄换成模拟的。
    const video = input.videoModel ? input : await readVideoDefault(db);
    const created = await db.transaction().execute(async (trx) => {
      const work = await trx
        .insertInto('works')
        .values({
          request_id: input.requestId,
          name: input.name,
          work_kind: input.kind,
          aspect_ratio: input.aspectRatio,
          style_type: input.styleType,
          style_description: input.styleDescription,
          budget_limit_cents: input.budgetLimitCents ?? null,
          video_model: video.videoModel,
          video_mode: input.videoMode ?? video.videoMode,
          fills_sound_since: input.fillsSound ? new Date() : null,
          ...(input.speaking ? { speaking: input.speaking } : {}),
          save_id: input.requestId,
        })
        .onConflict((conflict) => conflict.column('request_id').doNothing())
        .returningAll()
        .executeTakeFirst();
      // 一支 MV 正好一集，界面上不让人另外建。
      if (work?.work_kind === 'mv') {
        await trx
          .insertInto('episodes')
          .values({
            ...{ request_id: input.requestId, save_id: input.requestId, work_id: work.id },
            ...{ position: 1, title: '' },
          })
          .execute();
      }
      return work;
    });
    if (created) {
      reply.code(201);
      return toWork(created);
    }
    // 同一个请求同时到达了两次。
    return toWork((await findExisting()) as Selectable<WorksTable>);
  });

  app.get('/api/works/:id', async (request): Promise<Work> => {
    return findWork(paramsSchema.parse(request.params).id);
  });

  app.get('/api/works/:id/summary', async (request): Promise<WorkSummary> => {
    const { id } = paramsSchema.parse(request.params);
    return readWorkSummary(db, id, { withoutOpenings: request.agent !== null });
  });

  app.patch('/api/works/:id', async (request): Promise<Work> => {
    const { id } = paramsSchema.parse(request.params);
    const { version, saveId, ...changes } = workChangesSchema.parse(request.body);
    if (changes.budgetLimitCents !== undefined) requireBudgetPermission(request);
    if (changes.videoModel) await requireVideoModel(db, runtime, changes.videoModel);

    // 值为 undefined 的字段 Kysely 会跳过，不会改动。
    const row = await db
      .updateTable('works')
      .set({
        name: changes.name,
        style_type: changes.styleType,
        style_description: changes.styleDescription,
        budget_limit_cents: changes.budgetLimitCents,
        video_model: changes.videoModel,
        video_mode: changes.videoMode,
        speaking: changes.speaking,
        // 本来就开着的，还是从那时算起。
        fills_sound_since:
          changes.fillsSound === undefined
            ? undefined
            : changes.fillsSound
              ? sql<Date>`coalesce(fills_sound_since, now())`
              : null,
        save_id: saveId,
        updated_at: sql<Date>`now()`,
      })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', id)
      .where('version', '=', version)
      .returningAll()
      .executeTakeFirst();
    if (row) return toWork(row);

    const latest = await findWork(id);
    throw new ApiError(409, 'version_conflict', '这部作品刚被别人改过，你的修改还没有保存', {
      latest,
    });
  });
}
