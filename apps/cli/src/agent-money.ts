import type { Database } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';

/**
 * 恢复备份时，给 agent 的额度全部收回，“等你批准”的全部作废（packages/jobs 的 settleRestored）：备份之后花过、批准过
 * 多少，备份里不知道。做备份和恢复完都要说，不然主人以为都带过去了。没有的不说。
 */
export async function describeAgentMoney(
  db: Kysely<Database>,
  when: '以后恢复时' | '恢复时',
): Promise<string[]> {
  const { rows } = await sql<{ allowances: string | null; approvals: string | null }>`
    select to_regclass('agent_allowances') as allowances, to_regclass('agent_approvals') as approvals`.execute(
    db,
  );
  // 更早的版本还没有这两张表。
  if (!rows[0]?.allowances || !rows[0].approvals) return [];
  const count = async (query: Promise<{ count: number } | undefined>) => (await query)?.count ?? 0;
  const allowances = await count(
    db
      .selectFrom('agent_allowances')
      .select(sql<number>`count(*)::int`.as('count'))
      .where('ended_at', 'is', null)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]))
      .executeTakeFirst(),
  );
  const approvals = await count(
    db
      .selectFrom('agent_approvals')
      .select(sql<number>`count(*)::int`.as('count'))
      .where('status', '=', 'pending')
      .where('expires_at', '>', sql<Date>`now()`)
      .executeTakeFirst(),
  );
  const ended = [
    ...(allowances > 0 ? [`给 agent 的 ${allowances} 笔额度会收回，要重新给`] : []),
    ...(approvals > 0 ? [`“等你批准”的 ${approvals} 份会作废，要让 agent 重新提`] : []),
  ];
  return ended.length > 0 ? [`${when}，为了不重复花钱，${ended.join('；')}`] : [];
}
