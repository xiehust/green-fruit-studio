import type { Database, WorksTable } from '@green-fruit/db';
import {
  newWorkInputSchema,
  type Work,
  type WorkListItem,
  type WorkSummary,
  workChangesSchema,
} from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Kysely, type Selectable, sql } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { ApiError } from '../errors.ts';
import { readWorkSummary } from '../work-summary.ts';

const paramsSchema = z.object({ id: z.uuid() });

function toWork(row: Selectable<WorksTable>): Work {
  return {
    id: row.id,
    name: row.name,
    aspectRatio: row.aspect_ratio,
    styleType: row.style_type,
    styleDescription: row.style_description,
    budgetLimitCents: row.budget_limit_cents,
    version: row.version,
    saveId: row.save_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function requireBudgetPermission(request: FastifyRequest) {
  if (currentUser(request).role !== 'admin') {
    throw new ApiError(403, 'forbidden', '只有管理员可以设置预算上限');
  }
}

export function workRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  const findWork = async (id: string): Promise<Work> => {
    const row = await db.selectFrom('works').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', '没有这部作品');
    return toWork(row);
  };

  app.get('/api/works', async (): Promise<WorkListItem[]> => {
    const rows = await db.selectFrom('works').selectAll().orderBy('updated_at', 'desc').execute();
    const covers = await db
      .selectFrom('approved_reference_images as image')
      .innerJoin('approved_references as approved', 'approved.id', 'image.approved_id')
      .distinctOn('approved.work_id')
      .select(['approved.work_id', 'image.media_id'])
      .where('image.purpose', '=', 'wide')
      .orderBy('approved.work_id')
      .orderBy('approved.created_at', 'desc')
      .execute();
    return rows.map((row) => ({
      ...toWork(row),
      coverId: covers.find((cover) => cover.work_id === row.id)?.media_id ?? null,
    }));
  });

  app.post('/api/works', async (request, reply): Promise<Work> => {
    const input = newWorkInputSchema.parse(request.body);
    if (input.budgetLimitCents != null) requireBudgetPermission(request);
    // 响应丢失后，界面会用同一个编号重试。已经建过就返回那一部，不再新建。
    const created = await db
      .insertInto('works')
      .values({
        request_id: input.requestId,
        name: input.name,
        aspect_ratio: input.aspectRatio,
        style_type: input.styleType,
        style_description: input.styleDescription,
        budget_limit_cents: input.budgetLimitCents ?? null,
        save_id: input.requestId,
      })
      .onConflict((conflict) => conflict.column('request_id').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (created) {
      reply.code(201);
      return toWork(created);
    }
    const existing = await db
      .selectFrom('works')
      .selectAll()
      .where('request_id', '=', input.requestId)
      .executeTakeFirstOrThrow();
    return toWork(existing);
  });

  app.get('/api/works/:id', async (request): Promise<Work> => {
    return findWork(paramsSchema.parse(request.params).id);
  });

  app.get('/api/works/:id/summary', async (request): Promise<WorkSummary> => {
    return readWorkSummary(db, paramsSchema.parse(request.params).id);
  });

  app.patch('/api/works/:id', async (request): Promise<Work> => {
    const { id } = paramsSchema.parse(request.params);
    const { version, saveId, ...changes } = workChangesSchema.parse(request.body);
    if (changes.budgetLimitCents !== undefined) requireBudgetPermission(request);

    // 值为 undefined 的字段 Kysely 会跳过，不会改动。
    const row = await db
      .updateTable('works')
      .set({
        name: changes.name,
        style_type: changes.styleType,
        style_description: changes.styleDescription,
        budget_limit_cents: changes.budgetLimitCents,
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
