import type { Database } from '@green-fruit/db';
import { type Kysely, sql, type Transaction } from 'kysely';
import { ApiError } from './errors.ts';

/** 按顺序排列的内容，以及它们属于哪一级。 */
const PARENTS = {
  episodes: { table: 'works', column: 'work_id' },
  scenes: { table: 'episodes', column: 'episode_id' },
  shots: { table: 'scenes', column: 'scene_id' },
} as const;
export type OrderedTable = keyof typeof PARENTS;

/** 锁住上一级，返回排在最后的位置。新建和调序都先锁，一个一个来。 */
export async function nextPosition(
  trx: Transaction<Database>,
  table: OrderedTable,
  parentId: string,
): Promise<number> {
  await lockParent(trx, table, parentId);
  const siblings = await readOrder(trx, table, parentId);
  return (siblings.at(-1)?.position ?? 0) + 1;
}

/**
 * 移到 after 后面，after 为 null 时移到最前。只改 position，不改 version，
 * 所以不会和正在编辑的内容冲突。重复执行结果不变。只有移动的这一个算改过，被挤动的不算。
 */
export async function moveAfter(
  db: Kysely<Database>,
  table: OrderedTable,
  id: string,
  after: string | null,
) {
  await db.transaction().execute(async (trx) => {
    const { column } = PARENTS[table];
    const item = await trx
      .selectFrom(table)
      .select(sql<string>`${sql.ref(column)}`.as('parent_id'))
      .where('id', '=', id)
      .executeTakeFirst();
    if (!item) throw new ApiError(404, 'not_found', '要移动的内容已经不在了，请刷新');
    await lockParent(trx, table, item.parent_id);

    const others = (await readOrder(trx, table, item.parent_id)).filter((one) => one.id !== id);
    const index = after === null ? 0 : others.findIndex((one) => one.id === after) + 1;
    if (after !== null && index === 0) {
      throw new ApiError(409, 'version_conflict', '顺序刚被改过，没有移动。请刷新后再试');
    }
    const order = [...others.slice(0, index).map((one) => one.id), id].concat(
      others.slice(index).map((one) => one.id),
    );
    // 唯一约束在提交时才检查，所以中途可以重复。
    await sql`
      update ${sql.table(table)} as item set position = ordered.position,
        updated_at = case when item.id = ${id} then now() else item.updated_at end
      from unnest(${order}::uuid[]) with ordinality as ordered (id, position)
      where item.id = ordered.id and item.position <> ordered.position`.execute(trx);
  });
}

async function lockParent(trx: Transaction<Database>, table: OrderedTable, parentId: string) {
  const parent = await trx
    .selectFrom(PARENTS[table].table)
    .select('id')
    .where('id', '=', parentId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!parent) throw new ApiError(404, 'not_found', '上一级内容已经不在了，请刷新');
}

const readOrder = (trx: Transaction<Database>, table: OrderedTable, parentId: string) =>
  trx
    .selectFrom(table)
    .select(['id', 'position'])
    .where(sql.ref(PARENTS[table].column), '=', parentId)
    .orderBy('position')
    .execute();
