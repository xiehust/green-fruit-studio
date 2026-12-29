import { z } from 'zod';

/** 去掉首尾空白的文字。PostgreSQL 存不了空字符（\0），在这里拒绝，不要等到写库时出错。 */
export const textSchema = () =>
  z
    .string()
    .trim()
    .refine((value) => !value.includes('\0'), '不能包含空字符');

/** 去掉数据库存不了的空字符，把不成对的代理项（例如半个表情符号）换成 �。只用在不能拒绝的文字上，例如模型的回答。 */
export const toStorable = (text: string): string => text.replaceAll('\0', '').toWellFormed();

/** PostgreSQL 的 integer 能存的最大值。 */
export const INTEGER_MAX = 2_147_483_647;

/** 修改数据时带上的版本号。 */
export const versionSchema = z.int().positive().max(INTEGER_MAX);

/** 每次保存的唯一编号，由界面生成，和内容一起保存、一起返回。界面靠它认出自己的保存。 */
export const saveIdSchema = z.uuid();
