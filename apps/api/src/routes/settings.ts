import type { Database } from '@green-fruit/db';
import { readMinimaxAccess } from '@green-fruit/models/minimax';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type Character,
  characterChangesSchema,
  completeVoiceDelivery,
  locationChangesSchema,
  newCharacterInputSchema,
  newLocationInputSchema,
  newReferenceInputSchema,
  type Reference,
  type ReferenceKind,
  referenceChangesSchema,
  storedDelivery,
  type WorkSettings,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { readWorkVoices } from '../character-voices.ts';
import { createOnce } from '../create-once.ts';
import {
  characterNameTaken,
  isNameTaken,
  isUsedInShots,
  nameTaken,
  violatesForeignKey,
} from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { readReferences, toSummary } from '../references.ts';
import { findVoice, voiceProblem } from '../voices.ts';

export const idParamsSchema = z.object({ id: z.uuid() });

/** 角色、造型和地点的查看、新建、修改、停用、恢复和删除。 */
export function settingRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  app.get('/api/works/:id/settings', async (request): Promise<WorkSettings> => {
    const work = await findWork(db, idParamsSchema.parse(request.params).id);
    const locations = await readReferences(db, 'location', { workId: work.id });
    return {
      work,
      characters: await readCharacters(db, { workId: work.id }),
      locations: locations.map(toSummary),
      voices: await readWorkVoices(db, runtime, work.id, {
        withoutOpenings: request.agent !== null,
      }),
    };
  });

  app.post('/api/works/:id/characters', async (request, reply): Promise<Character> => {
    const work = await findWork(db, idParamsSchema.parse(request.params).id);
    const input = newCharacterInputSchema.parse(request.body);
    const { row, created } = await createOnce(
      '角色',
      () =>
        db
          .insertInto('characters')
          .values({
            request_id: input.requestId,
            save_id: input.requestId,
            work_id: work.id,
            name: input.name,
            appearance: input.appearance,
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst(),
      () => findByRequestId(db, 'characters', input.requestId),
      () => characterNameTaken(db, { workId: work.id, names: [input.name] }),
    );
    if (created) reply.code(201);
    return findCharacter(db, row.id);
  });

  app.post('/api/characters/:id/looks', async (request, reply): Promise<Reference> => {
    const { id } = idParamsSchema.parse(request.params);
    const input = newReferenceInputSchema.parse(request.body);
    const character = await findCharacter(db, id);
    const { row, created } = await createOnce(
      '造型',
      () =>
        db
          .insertInto('looks')
          .values({
            request_id: input.requestId,
            save_id: input.requestId,
            work_id: character.work.id,
            character_id: character.id,
            name: input.name,
            description: input.description,
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst()
          .catch((error) => {
            // 读到角色之后、写入之前，角色刚好被删掉了。
            if (!violatesForeignKey(error)) throw error;
            throw new ApiError(404, 'not_found', '没有这个角色');
          }),
      () => findByRequestId(db, 'looks', input.requestId),
    );
    if (created) reply.code(201);
    return findReference(db, 'look', row.id);
  });

  app.post('/api/works/:id/locations', async (request, reply): Promise<Reference> => {
    const work = await findWork(db, idParamsSchema.parse(request.params).id);
    const input = newLocationInputSchema.parse(request.body);
    const { row, created } = await createOnce(
      '地点',
      () =>
        db
          .insertInto('locations')
          .values({
            request_id: input.requestId,
            save_id: input.requestId,
            work_id: work.id,
            name: input.name,
            description: input.description,
            sound: input.sound ?? '',
          })
          .onConflict((conflict) => conflict.column('request_id').doNothing())
          .returning('id')
          .executeTakeFirst(),
      () => findByRequestId(db, 'locations', input.requestId),
    );
    if (created) reply.code(201);
    return findReference(db, 'location', row.id);
  });

  existingItemRoutes(app, db, {
    table: 'characters',
    label: '角色',
    find: (id) => findCharacter(db, id),
    parseChanges: async (body) => {
      const { version, saveId, voiceId, delivery, ...changes } = characterChangesSchema.parse(body);
      const voice = voiceId && findVoice(voiceId);
      if (voice === undefined && voiceId) {
        throw new ApiError(400, 'invalid_input', '音色列表里没有这个音色，请重新选择');
      }
      // 现在用不了的不能选，不然要到生成配音时才知道。
      const problem = voice && voiceProblem(voice, await readMinimaxAccess(db, runtime));
      if (problem) throw new ApiError(409, 'not_ready', problem);
      return {
        version,
        saveId,
        columns: {
          ...changes,
          voice_id: voiceId,
          delivery: delivery && JSON.stringify(storedDelivery(delivery)),
        },
      };
    },
    explainNameTaken: async (id, body) => {
      const { name, aliases = [] } = characterChangesSchema.parse(body);
      const { work } = await findCharacter(db, id);
      const names = name === undefined ? aliases : [name, ...aliases];
      return characterNameTaken(db, { workId: work.id, names, except: id });
    },
  });
  for (const kind of ['look', 'location'] as const) {
    existingItemRoutes(app, db, {
      table: kind === 'look' ? 'looks' : 'locations',
      label: kind === 'look' ? '造型' : '地点',
      find: (id) => findReference(db, kind, id),
      parseChanges: (body) => {
        const schema = kind === 'look' ? referenceChangesSchema : locationChangesSchema;
        const { version, saveId, ...columns } = schema.parse(body);
        return { version, saveId, columns };
      },
    });
  }
}

interface Changes {
  version: number;
  saveId: string;
  columns: Record<string, unknown>;
}
interface ItemRoutes<T> {
  table: 'characters' | 'looks' | 'locations';
  label: string;
  find: (id: string) => Promise<T>;
  /** columns 里值为 undefined 的不改。 */
  parseChanges: (body: unknown) => Changes | Promise<Changes>;
  /** 名称已被使用时，说明撞上了什么。 */
  explainNameTaken?: (id: string, body: unknown) => Promise<ApiError>;
}

/** 角色、造型和地点共用的规则，地址是 /api/表名/:id。 */
function existingItemRoutes<T>(
  app: FastifyInstance,
  db: Kysely<Database>,
  {
    table,
    label,
    find,
    parseChanges,
    explainNameTaken = async () => nameTaken(label),
  }: ItemRoutes<T>,
) {
  const url = `/api/${table}/:id`;

  app.get(url, async (request): Promise<T> => find(idParamsSchema.parse(request.params).id));

  app.patch(url, async (request): Promise<T> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, columns } = await parseChanges(request.body);
    const result = await db
      .updateTable(table)
      .set({ ...columns, save_id: saveId })
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('id', '=', id)
      .where('version', '=', version)
      .executeTakeFirst()
      .catch(async (error) => {
        throw isNameTaken(error) ? await explainNameTaken(id, request.body) : error;
      });
    const latest = await find(id);
    if (result.numUpdatedRows === 0n) {
      const message = `这个${label}刚被别人改过，你的修改还没有保存`;
      throw new ApiError(409, 'version_conflict', message, { latest });
    }
    return latest;
  });

  // 停用和恢复不改版本号和保存编号，所以不会和正在编辑的内容冲突。重复停用时保留第一次的时间。
  for (const [action, value] of [
    ['disable', sql<Date>`coalesce(disabled_at, now())`],
    ['restore', null],
  ] as const) {
    app.post(`${url}/${action}`, async (request): Promise<T> => {
      const { id } = idParamsSchema.parse(request.params);
      await db.updateTable(table).set({ disabled_at: value }).where('id', '=', id).execute();
      return find(id);
    });
  }

  // 没有定稿、也没用在镜头里的，连同参考图一起删除。其余由外键拦住，只能停用。
  app.delete(url, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const result = await db
      .deleteFrom(table)
      .where('id', '=', id)
      .executeTakeFirst()
      .catch((error) => {
        if (!violatesForeignKey(error)) throw error;
        if (isUsedInShots(error)) {
          const message = `这个${label}已经用在场或镜头里，不能删除，只能停用`;
          throw new ApiError(409, 'in_use', message);
        }
        const reason =
          table === 'characters'
            ? '这个角色有已经定稿的造型，或者照他的声音重说过台词'
            : `这个${label}已经定稿`;
        throw new ApiError(409, 'has_approved', `${reason}，不能删除，只能停用`);
      });
    if (result.numDeletedRows === 0n) throw new ApiError(404, 'not_found', `没有这个${label}`);
    return reply.code(204).send();
  });
}

const findByRequestId = (
  db: Kysely<Database>,
  table: 'characters' | 'looks' | 'locations',
  requestId: string,
) => db.selectFrom(table).select('id').where('request_id', '=', requestId).executeTakeFirst();

export async function findWork(db: Kysely<Database>, id: string) {
  const work = await db
    .selectFrom('works')
    .select(['id', 'name', 'work_kind as kind'])
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!work) throw new ApiError(404, 'not_found', '没有这部作品');
  return work;
}

export async function findReference(
  db: Kysely<Database>,
  kind: ReferenceKind,
  id: string,
): Promise<Reference> {
  const [reference] = await readReferences(db, kind, { id });
  if (!reference) {
    throw new ApiError(404, 'not_found', kind === 'look' ? '没有这个造型' : '没有这个地点');
  }
  return reference;
}

async function findCharacter(db: Kysely<Database>, id: string): Promise<Character> {
  const [character] = await readCharacters(db, { characterId: id });
  if (!character) throw new ApiError(404, 'not_found', '没有这个角色');
  return character;
}

async function readCharacters(
  db: Kysely<Database>,
  filter: { workId: string } | { characterId: string },
): Promise<Character[]> {
  const query = db
    .selectFrom('characters')
    .innerJoin('works', 'works.id', 'characters.work_id')
    .selectAll('characters')
    .select('works.name as work_name')
    .orderBy('characters.id');
  const rows = await ('workId' in filter
    ? query.where('characters.work_id', '=', filter.workId)
    : query.where('characters.id', '=', filter.characterId)
  ).execute();
  const looks = await readReferences(db, 'look', filter);
  return rows.map((row) => ({
    id: row.id,
    work: { id: row.work_id, name: row.work_name },
    name: row.name,
    aliases: row.aliases,
    appearance: row.appearance,
    voiceId: row.voice_id,
    delivery: completeVoiceDelivery(row.delivery),
    version: row.version,
    saveId: row.save_id,
    disabledAt: row.disabled_at?.toISOString() ?? null,
    looks: looks.filter((look) => look.character?.id === row.id).map(toSummary),
  }));
}
