import type { Database } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { anyOf } from '../any-of.ts';

/** 工具的参数里可能写着编号的几张表，都属于某一部作品。 */
const NAMED_BY_AGENT = [
  ...['episodes', 'scenes', 'segments', 'shots', 'lines'],
  ...['characters', 'looks', 'locations', 'musics'],
  ...['script_episodes', 'breakdowns', 'jobs', 'agent_approvals'],
];
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** 参数里全部的编号，不管写在哪一层。 */
const idsIn = (value: unknown): string[] => {
  if (typeof value === 'string') return UUID.test(value) ? [value] : [];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(idsIn) : [];
};

/**
 * 这一次读的，是不是归档了的作品。只看参数里的编号，所以新加的读的工具不用另外写。一批的编号是任务的 request_id。
 */
export async function isAboutArchived(db: Kysely<Database>, input: unknown): Promise<boolean> {
  const ids = idsIn(input);
  if (ids.length === 0) return false;
  const owners = NAMED_BY_AGENT.map(
    (table) => sql`select work_id from ${sql.table(table)} where id = ${anyOf(ids)}`,
  );
  const { rows } = await sql<{ found: boolean }>`
    select exists (
      select from works where archived_at is not null and (id = ${anyOf(ids)} or id in (
        ${sql.join(owners, sql` union all `)}
        union all select work_id from jobs where request_id = ${anyOf(ids)}))
    ) as found`.execute(db);
  return rows[0]?.found === true;
}
