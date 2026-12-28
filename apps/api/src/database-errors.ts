import pg from 'pg';
import { ApiError } from './errors.ts';

const violates = (error: unknown, code: string): error is pg.DatabaseError =>
  error instanceof pg.DatabaseError && error.code === code;

/** 名称的唯一约束都以 _name_unique 结尾。 */
export const isNameTaken = (error: unknown) =>
  violates(error, '23505') && error.constraint?.endsWith('_name_unique') === true;

export const nameTaken = (what: string) =>
  new ApiError(409, 'name_taken', `已经有同名的${what}了（停用的也算），请换一个名称`);

/** 还有别的数据引用它，所以数据库拒绝删除。 */
export const isStillReferenced = (error: unknown): error is pg.DatabaseError =>
  violates(error, '23503');

/** 删除被拒绝时，引用它的是场、镜头或台词，而不是定稿。 */
export const isUsedInShots = (error: pg.DatabaseError) =>
  ['scenes', 'shot_cast', 'lines'].includes(error.table ?? '');
