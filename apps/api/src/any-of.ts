import { type RawBuilder, sql } from 'kysely';

/**
 * 用在 where(列, '=', anyOf(ids))，等于其中任何一个。编号很多时用它，不用 in：
 * in 要给每个编号各传一个参数，几千个时光是解析就很慢。
 */
export const anyOf = (ids: readonly string[]): RawBuilder<string> => sql`any(${ids}::uuid[])`;
