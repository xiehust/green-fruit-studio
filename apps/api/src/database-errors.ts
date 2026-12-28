import type { Database } from '@green-fruit/db';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { ApiError } from './errors.ts';

const violates = (error: unknown, code: string): error is pg.DatabaseError =>
  error instanceof pg.DatabaseError && error.code === code;

/** 名称的唯一约束都以 _name_unique 结尾。 */
export const isNameTaken = (error: unknown) =>
  violates(error, '23505') && error.constraint?.endsWith('_name_unique') === true;

export const nameTaken = (what: string) =>
  new ApiError(409, 'name_taken', `已经有同名的${what}了（停用的也算），请换一个名称`);

/** 角色的称呼和别名放在一起查重，所以要说清楚撞上了谁的哪一个。except 是正在修改的角色。 */
export async function characterNameTaken(
  db: Kysely<Database>,
  { workId, names, except }: { workId: string; names: string[]; except?: string },
): Promise<ApiError> {
  const taken = await db
    .selectFrom('character_names')
    .innerJoin('characters', 'characters.id', 'character_names.character_id')
    .select(['character_names.name', 'characters.name as owner'])
    .where('character_names.work_id', '=', workId)
    .where('character_names.name', 'in', names)
    .$if(except !== undefined, (query) => query.where('characters.id', '!=', except as string))
    .executeTakeFirst();
  if (!taken) return nameTaken('角色');
  const { name, owner } = taken;
  const what = name === owner ? '称呼' : '别名';
  return new ApiError(
    409,
    'name_taken',
    `“${name}”已经是角色“${owner}”的${what}了（停用的也算），请换一个`,
  );
}

/** 违反外键：删除时还有别的数据引用它，或者新建时它要引用的数据已经不在了。 */
export const violatesForeignKey = (error: unknown): error is pg.DatabaseError =>
  violates(error, '23503');

/** 删除被拒绝时，引用它的是场、镜头或台词，而不是定稿。 */
export const isUsedInShots = (error: pg.DatabaseError) =>
  ['scenes', 'shot_cast', 'lines'].includes(error.table ?? '');

export const violatesUnique = (error: unknown, constraint: string) =>
  violates(error, '23505') && error.constraint === constraint;
