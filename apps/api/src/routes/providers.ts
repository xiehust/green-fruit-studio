import { randomUUID } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import { describeRetirement, findImageModel, isRetired, TextModelError } from '@green-fruit/models';
import { checkMinimaxKey, openMinimaxKey } from '@green-fruit/models/minimax';
import {
  findSelfHostedModel,
  type ModelRuntime,
  openVideoKey,
  readSandAiBalance,
} from '@green-fruit/models/sand-ai';
import { connectionOf, probeTextModel, recordObservation } from '@green-fruit/models/text';
import {
  type ConnectionTest,
  hasFixedModels,
  type ModelSettings,
  newProviderInputSchema,
  newTextModelInputSchema,
  PICTURE_PURPOSES,
  type Provider,
  PURPOSE_LABELS,
  type PurposeSettings,
  picturePurposeChangesSchema,
  providerChangesSchema,
  purposeChangesSchema,
  TEXT_PURPOSES,
  type TextModelSettings,
  textModelChangesSchema,
  type VideoProviderTest,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { createOnce } from '../create-once.ts';
import { isNameTaken, nameTaken, violatesForeignKey, violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import {
  checkConnection,
  isMoved,
  keyColumns,
  mergeConnection,
  readModelSettings,
  readProviders,
  toPurpose,
  toTextModel,
} from '../providers.ts';

const idParamsSchema = z.object({ id: z.uuid() });
const adminOnly = { config: { adminOnly: true } };

/** 供应商、文字模型和每个用途的默认模型。全部只有管理员能用，读取也一样。 */
export function providerRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  // 停止服务时不等测试连接，它最长要几分钟。
  const closing = new AbortController();
  app.addHook('preClose', async () => closing.abort());

  const findProvider = async (id: string): Promise<Provider> => {
    const [provider] = await readProviders(db, runtime, id);
    if (!provider) throw new ApiError(404, 'not_found', '没有这个供应商');
    return provider;
  };
  const findModel = async (id: string): Promise<TextModelSettings> => {
    const row = await db.selectFrom('text_models').selectAll().where('id', '=', id);
    const model = await row.executeTakeFirst();
    if (!model) throw new ApiError(404, 'not_found', '没有这个模型');
    return toTextModel(model);
  };

  app.get('/api/model-settings', adminOnly, async (): Promise<ModelSettings> => {
    return readModelSettings(db, runtime);
  });

  app.post('/api/providers', adminOnly, async (request, reply): Promise<Provider> => {
    const input = newProviderInputSchema.parse(request.body);
    const destination = { id: randomUUID(), ...checkConnection(input, runtime) };
    const key = keyColumns(input.key, destination, runtime);
    let alreadyHasOne = false;
    const { row, created } = await createOnce(
      '供应商',
      () =>
        db
          .insertInto('providers')
          .values({
            ...destination,
            ...(key as NonNullable<typeof key>),
            request_id: input.requestId,
            save_id: input.requestId,
            name: input.name,
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst()
          .catch((error) => {
            if (!violatesUnique(error, 'providers_one_per_video_protocol')) throw error;
            alreadyHasOne = true;
            return undefined;
          }),
      () =>
        db
          .selectFrom('providers')
          .select('id')
          .where('request_id', '=', input.requestId)
          .executeTakeFirst()
          .then((row) => {
            if (!row && alreadyHasOne) throw onlyOne();
            return row;
          }),
    );
    if (created) reply.code(201);
    return findProvider(row.id);
  });

  app.get('/api/providers/:id', adminOnly, async (request): Promise<Provider> => {
    return findProvider(idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/providers/:id', adminOnly, async (request): Promise<Provider> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, key, ...changes } = providerChangesSchema.parse(request.body);
    const saved = await db.transaction().execute(async (trx) => {
      // 锁住这一行：要不要重新填密钥，取决于现在保存的地址。
      const before = await trx
        .selectFrom('providers')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!before || before.version !== version) return false;
      // 用过它的任务按接口类型找模型，所以模型固定的不能改成别的，别的也不能改成它。
      if (
        (changes.protocol ?? before.protocol) !== before.protocol &&
        (hasFixedModels(before.protocol) || hasFixedModels(changes.protocol ?? before.protocol))
      ) {
        const message = '这种供应商和别的不能互相改，请另外添加一个';
        throw new ApiError(400, 'invalid_input', message);
      }
      const { name, ...connectionChanges } = changes;
      const connection =
        key || Object.keys(connectionChanges).length > 0
          ? checkConnection(mergeConnection(before, connectionChanges), runtime)
          : // 只改名称时不用再检查：地址以前能用、现在不再放行，也应该能改名称。
            before;
      const { protocol, auth, base_url, region } = connection;
      const destination = { protocol, auth, base_url, region };
      const keys = keyColumns(key, { id: before.id, ...destination }, runtime, before);
      await trx
        .updateTable('providers')
        .set({ name, ...destination, ...keys, save_id: saveId })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('id', '=', id)
        .execute()
        .catch((error) => {
          throw isNameTaken(error) ? nameTaken('供应商') : error;
        });
      // 上传过的素材属于原来密钥的账户，新密钥可能是另一个账户的。
      if (key) await trx.deleteFrom('vendor_assets').where('provider_id', '=', id).execute();
      if (key || isMoved(before, destination)) {
        await trx
          .updateTable('text_models')
          .set({ format_level: null, last_test: null })
          .where('provider_id', '=', id)
          .execute();
      }
      return true;
    });
    const latest = await findProvider(id);
    if (!saved) throw versionConflict('供应商', latest);
    return latest;
  });

  app.post('/api/providers/:id/models', adminOnly, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const input = newTextModelInputSchema.parse(request.body);
    if (hasFixedModels((await findProvider(id)).protocol)) {
      const message = '这个供应商的模型是固定的，不用添加';
      throw new ApiError(400, 'invalid_input', message);
    }
    const { row, created } = await createOnce(
      '模型',
      () =>
        db
          .insertInto('text_models')
          .values({
            request_id: input.requestId,
            save_id: input.requestId,
            provider_id: id,
            name: input.name,
            sees_images: input.seesImages,
            input_per_million_cents: input.inputPerMillionCents,
            output_per_million_cents: input.outputPerMillionCents,
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst()
          .catch((error) => {
            if (!violatesForeignKey(error)) throw error;
            throw new ApiError(404, 'not_found', '没有这个供应商');
          }),
      () =>
        db
          .selectFrom('text_models')
          .select('id')
          .where('request_id', '=', input.requestId)
          .executeTakeFirst(),
    );
    if (created) reply.code(201);
    return findModel(row.id);
  });

  app.patch('/api/text-models/:id', adminOnly, async (request): Promise<TextModelSettings> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, name, ...changes } = textModelChangesSchema.parse(request.body);
    const result = await db
      .updateTable('text_models')
      .set({
        name,
        sees_images: changes.seesImages,
        input_per_million_cents: changes.inputPerMillionCents,
        output_per_million_cents: changes.outputPerMillionCents,
        save_id: saveId,
      })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      // 换了模型名就是另一个模型，以前测试的结果不再适用。
      .$if(name !== undefined, (query) =>
        query.set({
          format_level: sql`case when name = ${name} then format_level end`,
          last_test: sql`case when name = ${name} then last_test end`,
        }),
      )
      .where('id', '=', id)
      .where('version', '=', version)
      .executeTakeFirst()
      .catch((error) => {
        throw isNameTaken(error) ? nameTaken('模型') : error;
      });
    const latest = await findModel(id);
    if (result.numUpdatedRows === 0n) throw versionConflict('模型', latest);
    return latest;
  });

  app.post('/api/text-models/:id/test', adminOnly, async (request): Promise<TextModelSettings> => {
    const { id } = idParamsSchema.parse(request.params);
    const model = await db
      .selectFrom('text_models')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!model) throw new ApiError(404, 'not_found', '没有这个模型');
    const provider = await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', model.provider_id)
      .executeTakeFirstOrThrow();

    let result: Omit<ConnectionTest, 'testedAt'>;
    try {
      result = await probeTextModel(
        connectionOf(provider, model, runtime.secrets),
        runtime,
        closing.signal,
      );
    } catch (error) {
      // 没有填密钥或解不开，还没有发出请求。
      if (!(error instanceof TextModelError)) throw error;
      const { code: problem, hint: message } = error;
      result = {
        ok: false,
        problem,
        message,
        steps: { connect: 'unknown', auth: 'bad', model: 'unknown', format: 'unknown' },
        formatLevel: null,
        usage: null,
        durationMs: 0,
      };
    }
    const test: ConnectionTest = { ...result, testedAt: new Date().toISOString() };
    request.log.info({ model: id, ok: test.ok, problem: test.problem }, '测试连接');

    // 失败可能只是一时连不上，所以保留以前记住的那一级。等待期间设置改过的话，结果不再适用，不保存。
    const saved = await recordObservation(
      db,
      { provider, model },
      { last_test: test, ...(test.formatLevel ? { format_level: test.formatLevel } : {}) },
    );
    const latest = await findModel(id);
    if (!saved) {
      const message = '测试期间设置被改过，这次的结果不算，请再测试一次';
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return latest;
  });

  /** 测试模型固定的供应商：Sand.ai 查余额，自部署的看有没有这个模型，MiniMax 查音色，都不花钱。文字供应商要测试具体的模型。 */
  app.post('/api/providers/:id/test', adminOnly, async (request): Promise<VideoProviderTest> => {
    const { id } = idParamsSchema.parse(request.params);
    const row = await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', '没有这个供应商');
    if (!hasFixedModels(row.protocol)) {
      throw new ApiError(400, 'invalid_input', '请测试这个供应商下面的具体模型');
    }
    if (row.protocol === 'minimax') {
      const account = openMinimaxKey(row, runtime);
      if ('problem' in account) return { ok: false, message: account.problem, balanceCents: null };
      const found = await checkMinimaxKey(runtime, account, closing.signal);
      request.log.info({ provider: id, ok: found.ok }, '测试 MiniMax 供应商');
      return { ...found, balanceCents: null };
    }
    const opened = openVideoKey(row, runtime);
    // 没有填密钥或解不开，还没有发出请求。
    if ('problem' in opened) return { ok: false, message: opened.problem, balanceCents: null };
    if (row.protocol === 'self_hosted_magi') {
      const server = { name: row.name, baseUrl: row.base_url ?? '', key: opened.key };
      const found = await findSelfHostedModel(runtime, server, closing.signal);
      request.log.info({ provider: id, ok: found.ok }, '测试视频供应商');
      return { ...found, balanceCents: null };
    }
    const result = await readSandAiBalance(runtime, opened.key ?? '', closing.signal);
    request.log.info({ provider: id, ok: result.ok }, '测试视频供应商');
    if (!result.ok) return { ok: false, message: result.message, balanceCents: null };
    return { ok: true, message: '密钥可以用', balanceCents: result.cents };
  });

  /** 图片用途用哪家的哪个图片模型。图片模型的列表写在程序里，和供应商的接口类型对得上就能选。 */
  for (const purpose of PICTURE_PURPOSES) {
    app.patch(`/api/purposes/${purpose}`, adminOnly, async (request): Promise<PurposeSettings> => {
      const { version, saveId, image } = picturePurposeChangesSchema.parse(request.body);
      if (image) {
        const model = findImageModel(image.modelId);
        if (!model) throw new ApiError(404, 'not_found', '没有这个图片模型');
        if (isRetired(model, new Date())) {
          throw new ApiError(409, 'disabled', describeRetirement(model, new Date()) ?? '');
        }
        const provider = await findProvider(image.providerId);
        if (provider.protocol !== model.protocol) {
          throw new ApiError(400, 'invalid_input', `供应商“${provider.name}”没有这个图片模型`);
        }
        if (!model.operations[purpose === 'look_image' ? 'sheet' : 'place']) {
          const message = `${model.label} 画不了${PURPOSE_LABELS[purpose]}，请换一个`;
          throw new ApiError(400, 'invalid_input', message);
        }
        if (provider.disabledAt) {
          throw new ApiError(409, 'disabled', '这个供应商已经停用，请先恢复或换一个');
        }
      }
      const row = await db
        .updateTable('purpose_models')
        .set({
          provider_id: image?.providerId ?? null,
          image_model: image?.modelId ?? null,
          save_id: saveId,
        })
        .set((eb) => ({ version: eb('version', '+', 1) }))
        .where('purpose', '=', purpose)
        .where('version', '=', version)
        .returningAll()
        .executeTakeFirst()
        .catch((error) => {
          // 查到之后、写入之前，供应商刚好被删掉了。
          if (!violatesForeignKey(error)) throw error;
          throw new ApiError(404, 'not_found', '没有这个供应商');
        });
      if (row) return toPurpose(row);
      const latest = await db
        .selectFrom('purpose_models')
        .selectAll()
        .where('purpose', '=', purpose)
        .executeTakeFirstOrThrow();
      throw versionConflict('默认模型', toPurpose(latest));
    });
  }

  app.patch('/api/purposes/:purpose', adminOnly, async (request): Promise<PurposeSettings> => {
    const { purpose } = z.object({ purpose: z.enum(TEXT_PURPOSES) }).parse(request.params);
    const { version, saveId, modelId } = purposeChangesSchema.parse(request.body);
    if (modelId) {
      const model = await db
        .selectFrom('text_models')
        .innerJoin('providers', 'providers.id', 'text_models.provider_id')
        .select(['text_models.disabled_at', 'providers.disabled_at as provider_disabled_at'])
        .where('text_models.id', '=', modelId)
        .executeTakeFirst();
      if (!model) throw new ApiError(404, 'not_found', '没有这个模型');
      if (model.disabled_at || model.provider_disabled_at) {
        throw new ApiError(409, 'disabled', '这个模型或它的供应商已经停用，请先恢复或换一个');
      }
    }
    const row = await db
      .updateTable('purpose_models')
      .set({ model_id: modelId, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('purpose', '=', purpose)
      .where('version', '=', version)
      .returningAll()
      .executeTakeFirst()
      .catch((error) => {
        // 查到之后、写入之前，模型刚好被删掉了。
        if (!violatesForeignKey(error)) throw error;
        throw new ApiError(404, 'not_found', '没有这个模型');
      });
    if (row) return toPurpose(row);
    const latest = await db
      .selectFrom('purpose_models')
      .selectAll()
      .where('purpose', '=', purpose)
      .executeTakeFirstOrThrow();
    throw versionConflict('默认模型', toPurpose(latest));
  });

  for (const { table, url, label, find } of [
    { table: 'providers', url: '/api/providers/:id', label: '供应商', find: findProvider },
    { table: 'text_models', url: '/api/text-models/:id', label: '模型', find: findModel },
  ] as const) {
    // 停用和恢复不改版本号和保存编号。重复停用时保留第一次的时间。
    for (const [action, value] of [
      ['disable', sql<Date>`coalesce(disabled_at, now())`],
      ['restore', null],
    ] as const) {
      app.post(`${url}/${action}`, adminOnly, async (request) => {
        const { id } = idParamsSchema.parse(request.params);
        await db.updateTable(table).set({ disabled_at: value }).where('id', '=', id).execute();
        return find(id);
      });
    }

    // 删除供应商时，它的模型和密钥一起删除。用过的由外键拦住，只能停用。
    app.delete(url, adminOnly, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const result = await db
        .deleteFrom(table)
        .where('id', '=', id)
        .executeTakeFirst()
        .catch((error) => {
          if (!violatesForeignKey(error)) throw error;
          throw new ApiError(
            409,
            'in_use',
            error.table === 'purpose_models'
              ? `这个${label}正在用作默认模型，请先换一个默认模型`
              : `这个${label}已经用过，不能删除，只能停用`,
          );
        });
      if (result.numDeletedRows === 0n) throw new ApiError(404, 'not_found', `没有这个${label}`);
      return reply.code(204).send();
    });
  }
}

const onlyOne = () =>
  new ApiError(409, 'name_taken', '已经有这种供应商了，请直接修改它，例如换密钥');

const versionConflict = (what: string, latest: object) =>
  new ApiError(409, 'version_conflict', `这个${what}刚被别人改过，你的修改还没有保存`, { latest });
